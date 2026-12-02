import { parseAbiItem, type Hex } from "viem";
import { scanLogs } from "@blackout/proofs";
import { clientFor, logRangeFor, parseChainId, readJson } from "@/lib/server/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXECUTED = parseAbiItem(
  "event SessionExecuted(address indexed agent, bytes32 indexed policyHash, address indexed target, bytes4 selector)",
);
const GRANTED = parseAbiItem(
  "event SessionGranted(address indexed agent, uint64 epoch, bytes32 indexed policyHash, uint48 validAfter, uint48 validUntil)",
);
const REVOKED = parseAbiItem("event SessionRevoked(address indexed agent, uint64 epoch)");
const COMMIT = parseAbiItem("event NewCommitment(bytes32 indexed commitment, uint256 indexed index, bytes encryptedOutput)");
const NULLIFIER = parseAbiItem("event NewNullifier(bytes32 indexed nullifier)");

export type FeedItem = {
  tx: Hex;
  block: number;
  ts: number; // unix seconds
  source: "live" | "proof";
  kind: "executed" | "granted" | "revoked" | "shielded" | "blocked" | "ok";
  label: string;
  actor?: string;
};

type State = { to: bigint; items: FeedItem[]; history?: FeedItem[] };
const state = new Map<number, State>();
const blockTs = new Map<string, number>();
const MAX_ITEMS = 40;
/** First look-back and per-poll cap, in blocks. Keeps one request bounded on 10-block providers. */
const FIRST = 60n;
const STEP = 150n;

async function tsOf(client: NonNullable<ReturnType<typeof clientFor>>, block: bigint) {
  const k = block.toString();
  if (!blockTs.has(k)) blockTs.set(k, Number((await client.getBlock({ blockNumber: block })).timestamp));
  return blockTs.get(k)!;
}

/** The recorded mainnet proof runs, with real block numbers and times read back from the chain once. */
async function history(chainId: number, client: NonNullable<ReturnType<typeof clientFor>>): Promise<FeedItem[]> {
  const out: FeedItem[] = [];
  const runs = [
    { file: `agent-proof-${chainId}.json`, shielded: false },
    { file: `agent-shielded-proof-${chainId}.json`, shielded: true },
  ];
  for (const r of runs) {
    const j = (await readJson(r.file)) as { steps?: { step: string; result: string; expect?: string; tx: Hex }[] } | undefined;
    const rows = await Promise.all(
      (j?.steps ?? []).map(async (s): Promise<FeedItem | undefined> => {
      try {
        const rc = await client.getTransactionReceipt({ hash: s.tx });
        const blocked = r.shielded ? /refused|no valid proof|bounded/i.test(s.result) : s.result !== "success";
        return {
          tx: s.tx,
          block: Number(rc.blockNumber),
          ts: await tsOf(client, rc.blockNumber),
          source: "proof" as const,
          kind: (blocked ? "blocked" : r.shielded ? "shielded" : "ok") as FeedItem["kind"],
          label: (r.shielded ? "shielded · " : "") + s.step.replace(/^\d+\s+/, "").replace(/\d{12,}/g, (n) => fmt(n)).replace(" base units", " tokens") + (blocked ? ` · ${s.result.replace(/\d{12,}/g, (n) => fmt(n))}` : ""),
        };
      } catch {
        return undefined; /* a pruned or unknown tx is skipped, never invented */
      }
      }),
    );
    for (const x of rows) if (x) out.push(x);
  }
  return out.sort((a, b) => b.block - a.block);
}

/**
 * GET /api/agents/feed?chainId=4663
 * Head block + agent activity straight from chain: every SessionExecuted / Granted / Revoked on any
 * AgentAccount and ShieldedVault commitments/nullifiers in recent blocks (incrementally cached), plus
 * the recorded proof-run transactions. Nothing here is simulated.
 */
const pending = new Map<number, Promise<Response>>();

export async function GET(req: Request) {
  const chainId = parseChainId(new URL(req.url).searchParams.get("chainId"));
  if (chainId === undefined) return Response.json({ error: "unsupported chainId" }, { status: 400 });
  // many tabs polling share one chain read; a slow provider is cut off instead of piling up requests
  let p = pending.get(chainId);
  if (!p) {
    p = within(read(chainId), 25_000)
      .catch((e) => {
        console.error("agents/feed", e instanceof Error ? e.message.split("\n")[0] : e);
        return Response.json({ error: "chain read failed" }, { status: 502 });
      })
      .finally(() => pending.delete(chainId));
    pending.set(chainId, p);
  }
  return (await p).clone();
}

async function read(chainId: number): Promise<Response> {
  const client = clientFor(chainId);
  if (!client) return Response.json({ error: "no rpc" }, { status: 503 });
  try {
    const head = await client.getBlockNumber({ cacheTime: 0 });
    const headTs = await tsOf(client, head);
    const vault = (await readJson(`shielded-chain-${chainId}.json`))?.ShieldedVault as Hex | undefined;
    let s = state.get(chainId);
    if (!s) s = { to: head - FIRST, items: [] };
    if (!s.history) s.history = await within(history(chainId, client), 15_000).catch(() => undefined);

    const fromBlock = s.to + 1n > head - STEP ? s.to + 1n : head - STEP;
    if (fromBlock <= head) {
      // unknown providers get the strictest common cap (10 blocks) instead of a failed first probe
      const maxRange = logRangeFor(chainId) ?? 10n;
      const fetch = async (r: { fromBlock: bigint; toBlock: bigint }) => {
        const [agents, shielded] = await Promise.all([
          client.getLogs({ events: [EXECUTED, GRANTED, REVOKED], ...r }),
          vault ? client.getLogs({ address: vault, events: [COMMIT, NULLIFIER], ...r }) : Promise.resolve([]),
        ]);
        return [...agents, ...shielded];
      };
      const logs = await scanLogs({ client, fromBlock, toBlock: head, maxRange, maxRequests: 40, fetch });
      const fresh: FeedItem[] = [];
      for (const l of logs) {
        const base = { tx: l.transactionHash!, block: Number(l.blockNumber), ts: await tsOf(client, l.blockNumber!), source: "live" as const };
        if (l.eventName === "SessionExecuted")
          fresh.push({ ...base, kind: "executed", label: `agent call ${l.args.selector} → ${short(l.args.target!)}`, actor: l.args.agent });
        else if (l.eventName === "SessionGranted")
          fresh.push({ ...base, kind: "granted", label: "session granted", actor: l.args.agent });
        else if (l.eventName === "SessionRevoked")
          fresh.push({ ...base, kind: "revoked", label: "session revoked", actor: l.args.agent });
        else if (l.eventName === "NewCommitment") fresh.push({ ...base, kind: "shielded", label: "shielded note sealed" });
        else if (l.eventName === "NewNullifier") fresh.push({ ...base, kind: "shielded", label: "shielded note spent" });
      }
      const seen = new Set(s.items.map((i) => i.tx + i.label));
      s.items = [...fresh.filter((i) => !seen.has(i.tx + i.label)).reverse(), ...s.items].slice(0, MAX_ITEMS);
      s.to = head;
    }
    state.set(chainId, s);
    return Response.json(
      { chainId, head: Number(head), headTs, live: s.items, history: s.history ?? [] },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    console.error("agents/feed", e instanceof Error ? e.message.split("\n")[0] : e);
    // never echo provider URLs back: keyed RPC endpoints are secrets
    return Response.json({ error: "chain read failed" }, { status: 502 });
  }
}

/** Proof amounts are 18-decimal base units; show them as plain numbers. */
function fmt(n: string) {
  return (Number(BigInt(n) / 10n ** 12n) / 1e6).toString();
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);
}

function short(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}
