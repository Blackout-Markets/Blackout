/// <reference lib="webworker" />
/**
 * Browser shielded wallet: holds the shielded keys (derived from one wallet signature), rebuilds the commitment
 * tree from public vault events, decrypts the user's notes, and plans + proves transact calls. Keys and notes
 * never leave this worker; the page only receives balances and the public calldata to send.
 */
import type { CompiledCircuit, ShieldedKeys, ShieldedWallet as Wallet, TransactProver as Prover } from "@blackout/shielded";
import type { Address, Hex } from "viem";

type Events = { commitments: { commitment: Hex; index: number; encryptedOutput: Hex }[]; nullifiers: Hex[] };
export type VaultRequest =
  | { id: number; type: "init"; signature: Hex; address: Address }
  | { id: number; type: "sync"; events: Events; assets: Address[] }
  | {
      id: number;
      type: "build";
      op: "deposit" | "transfer" | "withdraw";
      token: Address;
      amount: bigint;
      to?: Hex; // shielded address (transfer)
      recipient?: Address; // public address (withdraw)
      chainId: number;
      vault: Address;
    };
export type BuiltTx = {
  proof: { proof: Hex; root: Hex; nullifiers: readonly [Hex, Hex]; commitments: readonly [Hex, Hex] };
  ext: { recipient: Address; extAmount: bigint; token: Address; encryptedOutput1: Hex; encryptedOutput2: Hex };
  proveMs: number;
};
export type VaultResponse =
  | { id: number; type: "ready"; shieldedAddress: Hex }
  | { id: number; type: "balances"; balances: Record<string, bigint>; notes: number }
  | { id: number; type: "built"; tx: BuiltTx }
  | { id: number; type: "phase"; phase: string }
  | { id: number; type: "error"; message: string };

const post = (m: VaultResponse) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);
let sdk: typeof import("@blackout/shielded") | null = null;
let keys: ShieldedKeys | null = null;
let wallet: Wallet | null = null;
let prover: Prover | null = null;

async function load() {
  if (!sdk) {
    sdk = await import("@blackout/shielded");
    await sdk.initHash();
  }
  return sdk;
}

self.onmessage = async (e: MessageEvent<VaultRequest>) => {
  const m = e.data;
  try {
    const s = await load();
    if (m.type === "init") {
      keys = s.shieldedKeysFromSignature(m.signature, m.address);
      wallet = null;
      post({ id: m.id, type: "ready", shieldedAddress: s.encodeAddress(s.addressOf(keys)) });
      return;
    }
    if (!keys) throw new Error("unlock the shielded account first");
    if (m.type === "sync") {
      const w = new s.ShieldedWallet(keys);
      w.ingestCommitments(m.events.commitments);
      w.ingestNullifiers(m.events.nullifiers);
      wallet = w;
      const balances: Record<string, bigint> = {};
      for (const a of m.assets) balances[a.toLowerCase()] = w.balance(BigInt(a));
      post({ id: m.id, type: "balances", balances, notes: w.unspent().length });
      return;
    }
    // build
    if (!wallet) throw new Error("sync first");
    const asset = BigInt(m.token);
    const self_ = s.addressOf(keys);
    let inputs: import("@blackout/shielded").SpendInput[] = [];
    let outputs: import("@blackout/shielded").OutputSpec[];
    let extAmount = 0n;
    if (m.op === "deposit") {
      outputs = [{ to: self_, amount: m.amount }];
      extAmount = m.amount;
    } else {
      const picked = wallet.select(asset, m.amount);
      inputs = picked;
      const change = picked.reduce((a, n) => a + n.note.amount, 0n) - m.amount;
      if (m.op === "transfer") {
        if (!m.to) throw new Error("recipient shielded address missing");
        outputs = [{ to: s.decodeAddress(m.to), amount: m.amount }, { to: self_, amount: change }];
      } else {
        outputs = [{ to: self_, amount: change }];
        extAmount = -m.amount;
      }
    }
    const plan = s.planTransact({ keys, tree: wallet.tree, token: m.token, inputs, outputs, extAmount, recipient: m.recipient, chainId: m.chainId, vault: m.vault });
    if (!prover) {
      post({ id: m.id, type: "phase", phase: "Loading prover (first time only)" });
      const circuit = (await import("@blackout/shielded/artifacts/transact.json")).default as unknown as CompiledCircuit;
      prover = await s.TransactProver.create(circuit, { threads: 1, backend: s.BackendType.Wasm });
    }
    post({ id: m.id, type: "phase", phase: "Generating zero-knowledge proof in this browser" });
    const t0 = performance.now();
    const { args } = await prover.prove(plan);
    post({ id: m.id, type: "built", tx: { proof: args, ext: plan.ext, proveMs: Math.round(performance.now() - t0) } });
  } catch (err) {
    post({ id: m.id, type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
