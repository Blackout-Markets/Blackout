"use client";

import { useState } from "react";

type Schema = { schemaId: string; label: string; predicate: string; use: string };
type VerifyOut = {
  receipt: { proofId: string; schemaId: string; status: string; predicate: string; result: boolean; rawValue: null; checkedAt: number };
  subject: string;
  reason: string | null;
};

/**
 * zkPass result check (Proof Center). Takes a TransGate `launch(schemaId, wallet)` result, sends it to
 * POST /api/v1/proofs/zkpass/verify (same signature checks as ZkPassVerifier) and shows only the log-safe receipt.
 * Real states only: nothing here is simulated.
 */
export function ZkPassVerify({ chainId, schemas }: { chainId: number; schemas: Schema[] }) {
  const [schemaId, setSchemaId] = useState(schemas[0]?.schemaId ?? "");
  const [recipient, setRecipient] = useState("");
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<VerifyOut | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    setOut(null);
    try {
      let result: unknown;
      try {
        result = JSON.parse(raw);
      } catch {
        throw new Error("Paste the TransGate result as JSON.");
      }
      const res = await fetch(`/api/v1/proofs/zkpass/verify?chainId=${chainId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ schemaId, recipient, result }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error?.message ?? `HTTP ${res.status}`);
      setOut(j as VerifyOut);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "verification failed");
    } finally {
      setBusy(false);
    }
  };

  if (!schemas.length)
    return (
      <p className="mt-4 text-sm text-fg-2" data-testid="zkpass-no-schemas">
        No zkPass schema is configured on this server yet, so results cannot be checked here.
      </p>
    );

  return (
    <div className="mt-4 grid min-w-0 grid-cols-1 gap-3" data-testid="zkpass-verify">
      <select value={schemaId} onChange={(e) => setSchemaId(e.target.value)} className="w-full min-w-0 rounded border border-line bg-ink-900 px-3 py-2 font-mono text-sm">
        {schemas.map((s) => (
          <option key={s.schemaId} value={s.schemaId}>
            {s.label} · {s.predicate}
          </option>
        ))}
      </select>
      <input
        value={recipient}
        onChange={(e) => setRecipient(e.target.value.trim())}
        placeholder="wallet the proof is bound to (0x…)"
        className="w-full min-w-0 rounded border border-line bg-ink-900 px-3 py-2 font-mono text-xs"
      />
      <textarea
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        rows={4}
        placeholder="TransGate result JSON (taskId, uHash, publicFieldsHash, recipient, validatorAddress, allocatorSignature, validatorSignature)"
        className="w-full min-w-0 rounded border border-line bg-ink-900 px-3 py-2 font-mono text-xs"
      />
      <button
        type="button"
        onClick={run}
        disabled={busy || !schemaId || !recipient || !raw}
        className="justify-self-start rounded border border-line px-4 py-2 font-mono text-sm hover:border-celadon disabled:opacity-40"
      >
        {busy ? "Verifying…" : "Verify zkPass result"}
      </button>
      {err && <p className="font-mono text-sm text-warn">{err}</p>}
      {out && (
        <dl className="rounded border border-line" data-testid="zkpass-result">
          {[
            ["Status", out.receipt.result ? "PROOF VERIFIED" : `REJECTED · ${out.reason ?? out.receipt.status}`],
            ["Condition", out.receipt.predicate],
            ["Result", out.receipt.result ? "SATISFIED" : "NOT SATISFIED"],
            ["Raw value", "NOT REVEALED"],
            ["Provider", "zkPass"],
            ["Subject", out.subject],
            ["Proof id", `${out.receipt.proofId.slice(0, 10)}…${out.receipt.proofId.slice(-8)}`],
          ].map(([k, v]) => (
            <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2 last:border-0">
              <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{k}</dt>
              <dd className={`font-mono text-xs [overflow-wrap:anywhere] ${k === "Status" ? (out.receipt.result ? "text-celadon" : "text-warn") : "text-fg-2"}`}>{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
