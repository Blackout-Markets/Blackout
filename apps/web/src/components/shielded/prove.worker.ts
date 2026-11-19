/// <reference lib="webworker" />
/**
 * Runs the transact prover off the main thread. Single-threaded Barretenberg WASM: bb.js spawns its own
 * nested thread workers for multi-threading, which the bundler does not bootstrap reliably, so the in-process
 * Wasm backend is used inside this one worker instead.
 */
import type { CompiledCircuit } from "@blackout/shielded";

export type BenchStep = { label: string; ms: number; detail: string; ok: boolean };
export type BenchMessage =
  | { type: "phase"; phase: string }
  | { type: "done"; steps: BenchStep[]; proofBytes: number; publicInputs: string[] }
  | { type: "error"; message: string };

const post = (m: BenchMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async () => {
  try {
    const steps: BenchStep[] = [];
    const t = () => performance.now();
    let t0 = t();
    post({ type: "phase", phase: "Loading circuit" });
    const sdk = await import("@blackout/shielded");
    const circuit = (await import("@blackout/shielded/artifacts/transact.json")).default as unknown as CompiledCircuit;
    post({ type: "phase", phase: "Loading prover" });
    await sdk.initHash();
    const prover = await sdk.TransactProver.create(circuit, { threads: 1, backend: sdk.BackendType.Wasm });
    steps.push({ label: "Load prover", ms: t() - t0, detail: "WASM + 4 MB reference string", ok: true });

    const token = "0x00000000000000000000000000000000b1ac0002" as const; // test asset id, not a real token
    const vault = "0x00000000000000000000000000000000b1ac0001" as const;
    const common = { token, chainId: 46630, vault };
    const alice = sdk.randomShieldedKeys();
    const bob = sdk.randomShieldedKeys();
    const tree = new sdk.CommitmentTree();

    post({ type: "phase", phase: "Proving deposit" });
    t0 = t();
    const dep = sdk.planTransact({
      ...common,
      keys: alice,
      tree,
      inputs: [],
      outputs: [{ to: sdk.addressOf(alice), amount: 100_000000n }],
      extAmount: 100_000000n,
    });
    const p1 = await prover.prove(dep);
    steps.push({ label: "Prove deposit", ms: t() - t0, detail: "2-in / 2-out, 15,551 gates", ok: true });
    tree.insertPair(dep.commitments[0], dep.commitments[1]);

    post({ type: "phase", phase: "Proving transfer" });
    t0 = t();
    const tr = sdk.planTransact({
      ...common,
      keys: alice,
      tree,
      inputs: [{ note: dep.outputs[0], leafIndex: 0 }],
      outputs: [
        { to: sdk.addressOf(bob), amount: 60_000000n },
        { to: sdk.addressOf(alice), amount: 40_000000n },
      ],
      extAmount: 0n,
    });
    const p2 = await prover.prove(tr);
    steps.push({ label: "Prove private transfer", ms: t() - t0, detail: "spends the deposit note", ok: true });

    post({ type: "phase", phase: "Verifying" });
    t0 = t();
    const ok = await prover.verify(p2.args.proof, p2.publicInputs);
    steps.push({ label: "Verify in browser", ms: t() - t0, detail: ok ? "valid" : "invalid", ok });

    t0 = t();
    const forged = [...p2.publicInputs];
    forged[9] = p1.args.commitments[0]; // claim a different output note
    const rejected = !(await prover.verify(p2.args.proof, forged));
    steps.push({
      label: "Forged statement",
      ms: t() - t0,
      detail: rejected ? "rejected" : "ACCEPTED (bug)",
      ok: rejected,
    });

    await prover.destroy();
    post({ type: "done", steps, proofBytes: (p2.args.proof.length - 2) / 2, publicInputs: p2.publicInputs });
  } catch (e) {
    post({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
