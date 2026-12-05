"use client";

import Link from "next/link";
import { useState } from "react";

type Schema = { schemaId: string; label: string; predicate: string; use: string };
type PrepareOut = {
  ready: boolean;
  appId: string | null;
  schema: Schema;
  requirement: { binding: string | null; subject: string; maxAgeSeconds: number; oneTimeUse: boolean };
  launch: { sdk: string; action: string; args: { appId: string; schemaId: string; recipient: string } } | null;
  missing: string[];
};
type VerifyOut = {
  receipt: { proofId: string; schemaId: string; status: string; predicate: string; result: boolean; rawValue: null; checkedAt: number };
  subject: string;
  reason: string | null;
};

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-8)}`;

/**
 * zkPass private-proof flow (Proof Center). Step 1 picks a configured schema, step 2 shows exactly what is being
 * proven, step 3 preflights the proof (POST /proofs/zkpass/prepare) and reports the real readiness — TransGate only
 * launches once a DevHub app id and schema exist — then takes the TransGate `launch(schemaId, recipient)` result and
 * checks it with POST /proofs/zkpass/verify. Nothing is simulated and no raw value is shown or sent.
 */
export function ZkPassVerify({ chainId, appId, schemas }: { chainId: number; appId: string | null; schemas: Schema[] }) {
  const [schemaId, setSchemaId] = useState(schemas[0]?.schemaId ?? "");
  const [recipient, setRecipient] = useState("");
  const [maxAge, setMaxAge] = useState("60");
  const [prepared, setPrepared] = useState<PrepareOut | null>(null);
  const [prepBusy, setPrepBusy] = useState(false);
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<VerifyOut | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const schema = schemas.find((s) => s.schemaId === schemaId);

  const prepare = async () => {
    setPrepBusy(true);
    setErr(null);
    setPrepared(null);
    setOut(null);
    try {
      const res = await fetch(`/api/v1/proofs/zkpass/prepare?chainId=${chainId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ schemaId, subject: recipient, maxAgeSeconds: Math.round(Number(maxAge) * 60) }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error?.message ?? `HTTP ${res.status}`);
      setPrepared(j as PrepareOut);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "preflight failed");
    } finally {
      setPrepBusy(false);
    }
  };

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
        No zkPass schema is configured on this server yet, so a proof cannot be prepared or checked here. The owner
        registers the project and schemas at dev.zkpass.org, then sets <code className="font-mono">BLACKOUT_ZKPASS_APP_ID</code>{" "}
        and <code className="font-mono">BLACKOUT_ZKPASS_SCHEMAS</code>.
      </p>
    );

  return (
    <div className="mt-4 grid min-w-0 grid-cols-1 gap-4" data-testid="zkpass-verify">
      <div className="rounded border border-line px-4 py-3">
        <p className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-xs">
          <span className="uppercase tracking-wider text-fg-3">Proof provider</span>
          <span className={appId ? "text-celadon" : "text-fg-3"}>{appId ? "CONNECTED" : "NOT CONFIGURED"}</span>
        </p>
        <p className="mt-2 text-sm text-fg-2">
          zkPass · zkTLS / TransGate. The raw value is <span className="text-celadon">not revealed</span>; BLACKOUT receives
          only the condition result, schema id, proof id and the wallet the proof is bound to.
        </p>
      </div>

      <div>
        <p className="font-mono text-xs uppercase tracking-wider text-fg-3">1 · What do you need to prove?</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {schemas.map((s) => (
            <button
              key={s.schemaId}
              type="button"
              onClick={() => {
                setSchemaId(s.schemaId);
                setPrepared(null);
                setOut(null);
              }}
              className={`rounded border px-3 py-2 text-left text-sm ${schemaId === s.schemaId ? "border-celadon text-fg" : "border-line text-fg-2 hover:border-fg-3"}`}
            >
              <span className="block">{s.label}</span>
              <span className="mt-1 block font-mono text-[11px] text-fg-3">{s.predicate}</span>
            </button>
          ))}
        </div>
      </div>

      {schema && (
        <dl className="rounded border border-line" data-testid="zkpass-requirement">
          {(
            [
              ["Condition", schema.predicate],
              ["Source", "Authenticated HTTPS account"],
              ["Revealed to BLACKOUT", "Condition result only"],
              ["Raw value", "NOT REVEALED"],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2 last:border-0">
              <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{k}</dt>
              <dd className={`font-mono text-xs ${k === "Raw value" ? "text-celadon" : "text-fg-2"}`}>{v}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="grid gap-2 sm:grid-cols-[1fr_140px]">
        <input
          value={recipient}
          onChange={(e) => {
            setRecipient(e.target.value.trim());
            setPrepared(null);
          }}
          placeholder="wallet the proof is bound to (0x…)"
          className="w-full min-w-0 rounded border border-line bg-ink-900 px-3 py-2 font-mono text-xs"
        />
        <label className="flex items-center gap-2 rounded border border-line px-3 py-2 font-mono text-xs text-fg-3">
          max age
          <input
            value={maxAge}
            onChange={(e) => {
              setMaxAge(e.target.value);
              setPrepared(null);
            }}
            inputMode="numeric"
            className="w-full min-w-0 bg-transparent text-fg outline-none"
          />
          min
        </label>
      </div>

      <button
        type="button"
        onClick={prepare}
        disabled={prepBusy || !schemaId || recipient.length !== 42}
        className="justify-self-start rounded border border-line px-4 py-2 font-mono text-sm hover:border-celadon disabled:opacity-40"
      >
        {prepBusy ? "Preparing…" : "2 · Generate private proof"}
      </button>

      {prepared && (
        <dl className="rounded border border-line" data-testid="zkpass-prepared">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2">
            <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">TransGate</dt>
            <dd className={`font-mono text-xs ${prepared.ready ? "text-celadon" : "text-warn"}`}>
              {prepared.ready ? "READY" : "NOT CONFIGURED"}
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2">
            <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">App id</dt>
            <dd className="font-mono text-xs text-fg-2">{prepared.appId ?? "missing"}</dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2">
            <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">Schema id</dt>
            <dd className="font-mono text-xs text-fg-2">{schemaId}</dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2">
            <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">Max age</dt>
            <dd className="font-mono text-xs text-fg-2">{prepared.requirement.maxAgeSeconds}s · one-time use</dd>
          </div>
          {!prepared.ready && (
            <div className="px-4 py-3 text-sm text-warn">
              Missing: {prepared.missing.join(", ")}. Until then, a TransGate result produced elsewhere can still be
              pasted below and checked.
            </div>
          )}
          {prepared.launch && (
            <div className="px-4 py-3 font-mono text-[11px] text-fg-3">
              <p className="text-fg-2">{prepared.launch.sdk} · {prepared.launch.action}</p>
              <p className="mt-1 [overflow-wrap:anywhere]">{JSON.stringify(prepared.launch.args)}</p>
            </div>
          )}
        </dl>
      )}

      <div>
        <p className="font-mono text-xs uppercase tracking-wider text-fg-3">3 · TransGate result</p>
        <textarea
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          rows={4}
          placeholder="TransGate result JSON (taskId, uHash, publicFieldsHash, recipient, validatorAddress, allocatorSignature, validatorSignature)"
          className="mt-2 w-full min-w-0 rounded border border-line bg-ink-900 px-3 py-2 font-mono text-xs"
        />
      </div>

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
        <>
          <dl className="rounded border border-line" data-testid="zkpass-result">
            {[
              ["Status", out.receipt.result ? "PROOF VERIFIED" : `REJECTED · ${out.reason ?? out.receipt.status}`],
              ["Condition", out.receipt.predicate],
              ["Result", out.receipt.result ? "SATISFIED" : "NOT SATISFIED"],
              ["Raw value", "NOT REVEALED"],
              ["Provider", "zkPass"],
              ["Subject", out.subject],
              ["Proof id", short(out.receipt.proofId)],
            ].map(([k, v]) => (
              <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2 last:border-0">
                <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{k}</dt>
                <dd className={`font-mono text-xs [overflow-wrap:anywhere] ${k === "Status" ? (out.receipt.result ? "text-celadon" : "text-warn") : "text-fg-2"}`}>{v}</dd>
              </div>
            ))}
          </dl>
          {out.receipt.result && (
            <p className="flex flex-wrap gap-3 font-mono text-xs">
              <Link href="/agreements" className="rounded border border-line px-3 py-1.5 hover:border-celadon">
                Use for settlement
              </Link>
              <Link href="/agents" className="rounded border border-line px-3 py-1.5 hover:border-celadon">
                Use for agent policy
              </Link>
            </p>
          )}
        </>
      )}
    </div>
  );
}
