import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chainById, DEFAULT_CHAIN, localAnvil, robinhoodMainnet, robinhoodTestnet, rpcUrlsFor } from "@blackout/chains";
import { buildReceipt, ReceiptError, type ReceiptContracts } from "@blackout/proofs";
import type { BlackoutReceipt } from "@blackout/schemas";
import { createPublicClient, fallback, http, type Address, type Hex, type PublicClient } from "viem";

/**
 * Server-side receipt lookup. Contract addresses come from contracts/deployments/{chain,shielded-chain}-<id>.json
 * (written by the forge deploy scripts). A chain without deployments simply has no receipts: nothing is mocked.
 */
const DEPLOYMENTS = resolve(process.cwd(), "../../contracts/deployments");

const RPC_OVERRIDE: Record<number, string | undefined> = {
  // RPC_TESTNET / RPC_MAINNET are server-only: keyed provider URLs must never reach the browser bundle.
  [robinhoodTestnet.id]: process.env.RPC_TESTNET || process.env.NEXT_PUBLIC_RPC_TESTNET || undefined,
  [robinhoodMainnet.id]: process.env.RPC_MAINNET || process.env.NEXT_PUBLIC_RPC_MAINNET || undefined,
  [localAnvil.id]: process.env.RPC_LOCAL || undefined,
};

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(resolve(DEPLOYMENTS, file), "utf8"));
  } catch {
    return undefined;
  }
}

export async function receiptContracts(chainId: number): Promise<(ReceiptContracts & { vault?: Address; timelock?: Address; gate?: Address }) | undefined> {
  const [t1, t3, gov] = await Promise.all([
    readJson(`chain-${chainId}.json`),
    readJson(`shielded-chain-${chainId}.json`),
    readJson(`governance-chain-${chainId}.json`),
  ]);
  if (!t1) return undefined;
  const blocks = [t1.deployBlock, t3?.deployBlock].filter((b): b is number => typeof b === "number");
  return {
    escrow: t1.BilateralEscrow as Address,
    engine: t1.AgreementEngine as Address,
    proofRegistry: t3?.ProofRegistry as Address | undefined,
    proofCondition: t3?.ProofCondition as Address | undefined,
    vault: t3?.ShieldedVault as Address | undefined,
    timelock: gov?.TimelockController as Address | undefined,
    gate: gov?.AdminGate as Address | undefined,
    fromBlock: blocks.length ? BigInt(Math.min(...blocks)) : 0n,
  };
}

export function clientFor(chainId: number): PublicClient | undefined {
  const chain = chainById(chainId);
  if (!chain) return undefined;
  const urls = rpcUrlsFor(chain, RPC_OVERRIDE[chainId]);
  return createPublicClient({ chain, transport: fallback(urls.map((u) => http(u, { timeout: 8_000, retryCount: 1 })))});
}

export type ReceiptLookup =
  | { ok: true; receipt: BlackoutReceipt }
  | { ok: false; status: number; error: string };

export function parseChainId(raw: string | null | undefined): number | undefined {
  if (raw == null || raw === "") return DEFAULT_CHAIN.id;
  const n = Number(raw);
  return Number.isInteger(n) && chainById(n) ? n : undefined;
}

export async function lookupReceipt(chainId: number, id: string): Promise<ReceiptLookup> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(id)) return { ok: false, status: 400, error: "settlement id must be 32-byte hex" };
  const contracts = await receiptContracts(chainId);
  const client = clientFor(chainId);
  if (!contracts || !client) return { ok: false, status: 404, error: `settlement contracts are not deployed on chain ${chainId}` };
  try {
    return { ok: true, receipt: await buildReceipt(client, contracts, id as Hex) };
  } catch (e) {
    if (e instanceof ReceiptError) {
      const status = e.code === "NOT_SETTLED" || e.code === "NOT_FOUND" ? 404 : e.code === "MISMATCH" ? 409 : 422;
      return { ok: false, status, error: e.message };
    }
    console.error("receipt lookup", e);
    return { ok: false, status: 502, error: "chain read failed" };
  }
}
