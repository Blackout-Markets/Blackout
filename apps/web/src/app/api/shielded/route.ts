import { parseAbi, parseAbiItem, type Address, type Hex } from "viem";
import { scanLogs } from "@blackout/proofs";
import { explorerTxUrl } from "@blackout/chains";
import {
  clientFor,
  logRangeFor,
  parseChainId,
  readJson,
} from "@/lib/server/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const COMMIT = parseAbiItem(
  "event NewCommitment(bytes32 indexed commitment, uint256 indexed index, bytes encryptedOutput)",
);
const NULLIFIER = parseAbiItem("event NewNullifier(bytes32 indexed nullifier)");
const ERC20 = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
]);
const VAULT = parseAbi(["function depositCap(address) view returns (uint256)"]);

type Commitment = { commitment: Hex; index: number; encryptedOutput: Hex };
type Cache = { to: bigint; commitments: Commitment[]; nullifiers: Hex[] };
const cache = new Map<number, Cache>();
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * Cold-start state: the committed snapshot (scripts/shielded-snapshot.mjs) when it belongs to this vault,
 * otherwise empty from the deploy block. Only blocks after `to` are then scanned on chain, so a fresh
 * server answers in one or two log reads instead of re-reading everything since deployment.
 */
async function seed(
  chainId: number,
  vault: Address,
  deployBlock: number | undefined,
): Promise<Cache> {
  const snap = await readJson(`shielded-snapshot-${chainId}.json`);
  const ok =
    snap &&
    typeof snap.vault === "string" &&
    snap.vault.toLowerCase() === vault.toLowerCase() &&
    Number.isInteger(snap.to) &&
    Array.isArray(snap.commitments) &&
    Array.isArray(snap.nullifiers) &&
    (snap.commitments as Commitment[]).every((c, i) => c.index === i);
  if (ok)
    return {
      to: BigInt(snap.to as number),
      commitments: snap.commitments as Commitment[],
      nullifiers: snap.nullifiers as Hex[],
    };
  return { to: BigInt(deployBlock ?? 0) - 1n, commitments: [], nullifiers: [] };
}

/**
 * GET /api/shielded?chainId=46630[&owner=0x…][&tx=0x…]
 * Public data a browser shielded wallet needs, read server-side so the page works without a browser RPC:
 * vault + listed assets (symbol, decimals, deposit cap; owner balance/allowance), every NewCommitment /
 * NewNullifier since deployment (incrementally cached), and optionally one tx receipt. No secrets: the
 * notes stay encrypted and only the user's browser holds the viewing key.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const chainId = parseChainId(q.get("chainId"));
  const owner = q.get("owner");
  const tx = q.get("tx");
  if (chainId === undefined)
    return Response.json({ error: "unsupported chainId" }, { status: 400 });
  if (owner && !ADDR.test(owner))
    return Response.json({ error: "bad owner" }, { status: 400 });
  if (tx && !HASH.test(tx))
    return Response.json({ error: "bad tx" }, { status: 400 });
  const dep = await readJson(`shielded-chain-${chainId}.json`);
  const client = clientFor(chainId);
  if (!dep?.ShieldedVault || !client)
    return Response.json({ deployed: false }, { status: 404 });
  const vault = dep.ShieldedVault as Address;
  const assets = ((dep.assets as Address[] | undefined) ?? []).filter((a) =>
    ADDR.test(a),
  );

  try {
    if (tx) {
      const r = await client
        .getTransactionReceipt({ hash: tx as Hex })
        .catch(() => null);
      return Response.json(
        {
          tx: r
            ? {
                status: r.status,
                blockNumber: Number(r.blockNumber),
                gasUsed: r.gasUsed.toString(),
                url: explorerTxUrl(chainId, tx),
              }
            : null,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const head = await client.getBlockNumber({ cacheTime: 0 });
    const c =
      cache.get(chainId) ??
      (await seed(chainId, vault, dep.deployBlock as number | undefined));
    if (head > c.to) {
      const fromBlock = c.to + 1n;
      // the official testnet RPC allows 100 000 blocks per eth_getLogs; stay under it
      const maxRange = logRangeFor(chainId) ?? 50_000n;
      const fetchLogs = (r: { fromBlock: bigint; toBlock: bigint }) =>
        client.getLogs({
          address: vault,
          events: [COMMIT, NULLIFIER],
          fromBlock: r.fromBlock,
          toBlock: r.toBlock,
        });
      const logs = await scanLogs({
        client,
        fromBlock,
        toBlock: head,
        maxRange,
        fetch: fetchLogs,
      });
      const next: Cache = {
        to: head,
        commitments: [...c.commitments],
        nullifiers: [...c.nullifiers],
      };
      for (const l of logs) {
        if (l.eventName === "NewCommitment")
          next.commitments.push({
            commitment: l.args.commitment!,
            index: Number(l.args.index!),
            encryptedOutput: l.args.encryptedOutput!,
          });
        else next.nullifiers.push(l.args.nullifier!);
      }
      cache.set(chainId, next);
    }
    const s = cache.get(chainId)!;

    const info = await Promise.all(
      assets.map(async (a) => {
        const [symbol, decimals, cap, balance, allowance] = await Promise.all([
          client.readContract({
            address: a,
            abi: ERC20,
            functionName: "symbol",
          }),
          client.readContract({
            address: a,
            abi: ERC20,
            functionName: "decimals",
          }),
          client.readContract({
            address: vault,
            abi: VAULT,
            functionName: "depositCap",
            args: [a],
          }),
          owner
            ? client.readContract({
                address: a,
                abi: ERC20,
                functionName: "balanceOf",
                args: [owner as Address],
              })
            : 0n,
          owner
            ? client.readContract({
                address: a,
                abi: ERC20,
                functionName: "allowance",
                args: [owner as Address, vault],
              })
            : 0n,
        ]);
        return {
          address: a,
          symbol,
          decimals,
          cap: cap.toString(),
          balance: balance.toString(),
          allowance: allowance.toString(),
        };
      }),
    );
    return Response.json(
      {
        chainId,
        vault,
        head: Number(s.to),
        assets: info,
        commitments: s.commitments,
        nullifiers: s.nullifiers,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    console.error("shielded read", e);
    return Response.json({ error: "chain read failed" }, { status: 502 });
  }
}
