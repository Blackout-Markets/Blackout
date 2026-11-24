import { readJson, clientFor, logRangeFor } from "@/lib/server/receipts";
import { AgreementKeeper, keeperTick, type KeeperSent } from "@blackout/api";
import { chainById } from "@blackout/chains";
import { createWalletClient, custom, formatEther, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Hosted agreement keeper. Off unless KEEPER_PRIVATE_KEY is set. Runs inside the web server process, one round every
 * KEEPER_INTERVAL seconds (default 30) on KEEPER_CHAIN_ID (default 46630). It sends only the permissionless
 * AgreementEngine.finalize / refund, which pay the named payee / payer: the key pays gas, never receives funds and has
 * no rights. Mainnet needs KEEPER_ALLOW_MAINNET=1 on top. Status (no secrets) at GET /api/keeper.
 */
type State = {
  enabled: boolean;
  chainId: number;
  address?: Address;
  intervalSec: number;
  startedAt?: number;
  lastTick?: { head: string; at: number; tracked: number; waiting: number; unrecoverable: number; ms: number };
  /** gas balance of the keeper wallet, wei as a string; low = below KEEPER_MIN_BALANCE (default 0.0002 ETH) */
  balance?: { wei: string; eth: string; low: boolean; minWei: string };
  lastError?: { at: number; message: string };
  ticks: number;
  recent: KeeperSent[];
  disabledReason?: string;
};

const g = globalThis as unknown as { __blackoutKeeper?: State };
const MAINNET = 4663;

export function keeperState(): State {
  return g.__blackoutKeeper ?? { enabled: false, chainId: Number(process.env.KEEPER_CHAIN_ID ?? 46630), intervalSec: 0, ticks: 0, recent: [], disabledReason: "KEEPER_PRIVATE_KEY not set" };
}

export async function startKeeper(): Promise<void> {
  if (g.__blackoutKeeper) return;
  const chainId = Number(process.env.KEEPER_CHAIN_ID ?? 46630);
  const intervalSec = Math.max(10, Number(process.env.KEEPER_INTERVAL ?? 30) || 30);
  const st: State = { enabled: false, chainId, intervalSec, ticks: 0, recent: [] };
  g.__blackoutKeeper = st;
  let k = process.env.KEEPER_PRIVATE_KEY ?? "";
  if (!k) return void (st.disabledReason = "KEEPER_PRIVATE_KEY not set");
  if (chainId === MAINNET && process.env.KEEPER_ALLOW_MAINNET !== "1") return void (st.disabledReason = "mainnet needs KEEPER_ALLOW_MAINNET=1");
  const chain = chainById(chainId);
  const client = clientFor(chainId);
  const dep = await readJson(`chain-${chainId}.json`);
  if (!chain || !client || !dep?.AgreementEngine || !dep?.SettlementFactory) return void (st.disabledReason = `no AgreementEngine deployment for chain ${chainId}`);
  if (!k.startsWith("0x")) k = `0x${k}`;
  const account = privateKeyToAccount(k as Hex);
  k = "";
  const wallet = createWalletClient({ account, chain, transport: custom({ request: (a) => client.request(a as never) }) }); // same RPC fallback as reads
  const keeper = new AgreementKeeper(client, { engine: dep.AgreementEngine as Address, factory: dep.SettlementFactory as Address }, BigInt(Number(process.env.KEEPER_FROM_BLOCK ?? dep.deployBlock ?? 0)), { maxRange: logRangeFor(chainId) ?? 50_000n });
  Object.assign(st, { enabled: true, address: account.address, startedAt: Math.floor(Date.now() / 1000) });
  const minWei = (() => {
    try {
      return parseEther(process.env.KEEPER_MIN_BALANCE ?? "0.0002");
    } catch {
      return parseEther("0.0002");
    }
  })();
  let running = false;
  const round = async () => {
    if (running) return;
    running = true;
    const t0 = Date.now();
    try {
      const r = await keeperTick(keeper, client, wallet as never);
      st.ticks++;
      st.lastTick = { head: r.head.toString(), at: r.at, tracked: r.tracked, waiting: r.waiting, unrecoverable: r.unrecoverable, ms: Date.now() - t0 };
      const wei = await client.getBalance({ address: account.address });
      const low = wei < minWei;
      if (low && !st.balance?.low) console.warn(`[keeper] ${account.address} gas balance ${formatEther(wei)} ETH is below ${formatEther(minWei)} ETH: top it up`);
      st.balance = { wei: wei.toString(), eth: formatEther(wei), low, minWei: minWei.toString() };
      st.recent = [...r.sent.filter((x) => x.status !== "skipped" || x.reason !== "plan only"), ...st.recent].slice(0, 50);
    } catch (e) {
      st.lastError = { at: Math.floor(Date.now() / 1000), message: (e as Error).message.split("\n")[0]!.replace(/https?:\/\/\S+/g, "<rpc>") };
    } finally {
      running = false;
    }
  };
  void round();
  setInterval(round, intervalSec * 1000).unref?.();
}
