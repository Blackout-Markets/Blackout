"use client";

import { useState } from "react";
import type { BenchMessage, BenchStep } from "./prove.worker";

type Result = { steps: BenchStep[]; proofBytes: number; publicInputs: string[] };

const LABELS = [
  "membership root",
  "pre root",
  "post root",
  "insert slot",
  "public amount",
  "public asset",
  "ext data hash",
  "nullifier 1",
  "nullifier 2",
  "commitment 1",
  "commitment 2",
];

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

/**
 * Runs the real transact circuit in this browser (see prove.worker.ts): a test deposit, then a private transfer that spends it.
 * Random keys, a fixed test token address and no chain: this measures proving, it settles nothing.
 */
export function ProveBench() {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState("");

  function run() {
    setBusy(true);
    setError(null);
    setRes(null);
    const worker = new Worker(new URL("./prove.worker.ts", import.meta.url));
    const finish = () => {
      worker.terminate();
      setBusy(false);
      setPhase("");
    };
    worker.onmessage = (e: MessageEvent<BenchMessage>) => {
      const m = e.data;
      if (m.type === "phase") setPhase(m.phase);
      else if (m.type === "error") {
        setError(m.message);
        finish();
      } else {
        setRes({ steps: m.steps, proofBytes: m.proofBytes, publicInputs: m.publicInputs });
        finish();
      }
    };
    worker.onerror = (e) => {
      setError(e.message || "prover worker failed to start");
      finish();
    };
    worker.postMessage("run");
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-4">
        <button className="btn-signal" onClick={run} disabled={busy}>
          {busy ? "Proving in this tab" : res ? "Run again" : "Prove in this browser"}
        </button>
        <p className="font-mono text-xs text-fg-3" aria-live="polite">
          {busy && phase ? `${phase}…` : "Test notes, random keys. Nothing is sent anywhere."}
        </p>
      </div>
      {error && (
        <p role="alert" className="mt-4 border-l-2 border-danger pl-3 font-mono text-xs text-danger">
          {error}
        </p>
      )}
      {res && (
        <div className="mt-8 grid gap-px overflow-hidden rounded-[14px] border border-line bg-line lg:grid-cols-2">
          <section className="min-w-0 bg-ink-925 p-6">
            <p className="label">Timings · one thread, in a background worker</p>
            <ul className="mt-4 divide-y divide-line font-mono text-xs">
              {res.steps.map((s) => (
                <li
                  key={s.label}
                  className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
                >
                  <span className="text-fg">{s.label}</span>
                  <span className="text-fg-2 sm:text-right">
                    <span className={s.ok ? "" : "text-danger"}>{s.detail}</span> ·{" "}
                    {Math.round(s.ms).toLocaleString("en-US")} ms
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-4 font-mono text-xs text-fg-3">
              Proof {res.proofBytes.toLocaleString("en-US")} bytes. Load time includes fetching the prover once.
            </p>
          </section>
          <section className="min-w-0 bg-ink-925 p-6">
            <p className="label">What the chain would see for the transfer</p>
            <ul className="mt-4 divide-y divide-line font-mono text-xs">
              {res.publicInputs.map((v, i) => (
                <li key={LABELS[i]} className="flex justify-between gap-4 py-2">
                  <span className="text-fg-3">{LABELS[i]}</span>
                  <span className="text-fg-2">{BigInt(v) < 1000n ? BigInt(v).toString() : short(v)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs leading-relaxed text-fg-3">
              Amount and asset are 0 for a private transfer. The 60 / 40 split, both owners and the asset stay in the
              notes, which only the recipients can decrypt.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
