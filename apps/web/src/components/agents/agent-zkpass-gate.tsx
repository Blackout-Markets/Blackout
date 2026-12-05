import Link from "next/link";

/**
 * Proof-gated agent authority. Honest status: the gate is
 * shown as REQUIRED only once AgentProofGate is deployed; TransGate is CONNECTED only with a DevHub app id + schemas.
 * Nothing here grants a session; the real grant is AgentProofGate.grantSessionWithProof on chain.
 */
export function AgentZkPassGate({
  gate,
  transgate,
  appId,
  schemas,
}: {
  gate: string;
  transgate: string;
  appId: string | null;
  schemas: { schemaId: string; label: string }[];
}) {
  const live = gate === "LIVE";
  const connected = transgate === "CONNECTED";
  const schema = schemas.find((s) => /verified|account|eligib/i.test(`${s.schemaId} ${s.label}`)) ?? schemas[0];
  return (
    <section className="mt-10 rounded-lg border border-line" data-testid="agent-zkpass-gate">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line bg-ink-900 px-5 py-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-fg-3">Proof-gated authority</h2>
        <span className={`font-mono text-xs ${live ? "text-celadon" : "text-fg-3"}`}>{live ? "REQUIRED" : gate}</span>
      </div>
      <div className="grid gap-6 p-5 lg:grid-cols-[1.15fr_1fr]">
        <div>
          <p className="text-sm text-fg-2">
            An agent session can be granted only together with a fresh zkPass proof for the owner&apos;s wallet. The proof
            unlocks <span className="font-mono text-fg">grantSession</span>; every existing AgentAccount limit — targets,
            per-call cap, daily cap, expiry, revocation — still applies unchanged afterwards.
          </p>
          <dl className="mt-4 rounded border border-line">
            {(
              [
                ["Private proof gate", schema ? `zkPass · ${schema.label}` : "zkPass · not configured"],
                ["Provider", connected ? "TransGate" : "NOT CONFIGURED"],
                ["Max age", "60 min (example policy)"],
                ["Binding", "proof recipient = owner wallet"],
                ["Raw data", "NOT STORED"],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2 last:border-0">
                <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{k}</dt>
                <dd className={`font-mono text-xs ${v === "NOT STORED" ? "text-celadon" : "text-fg-2"}`}>{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {live && connected ? (
              <Link href="/proofs" className="rounded border border-celadon px-4 py-2 font-mono text-sm text-celadon hover:bg-celadon/10">
                Generate proof &amp; grant session
              </Link>
            ) : (
              <span className="rounded border border-line px-4 py-2 font-mono text-sm text-fg-3">
                Unavailable until the gate is deployed and zkPass is configured
              </span>
            )}
            <Link href="/proofs" className="font-mono text-xs text-fg-3 underline-offset-4 hover:text-fg hover:underline">
              Proof Center
            </Link>
          </div>
          {!appId && (
            <p className="mt-3 font-mono text-[11px] text-fg-3">
              Missing: BLACKOUT_ZKPASS_APP_ID. The gate contract is deployed separately (DeployZkPass) and needs no app id.
            </p>
          )}
        </div>
        <div className="rounded border border-line bg-ink-900 p-4">
          <p className="font-mono text-[11px] uppercase tracking-wider text-fg-3">Session path</p>
          <ol className="mt-3 space-y-1 font-mono text-xs">
            {["SESSION REQUEST", "POLICY CHECK", "PRIVATE PROOF", live && connected ? "VERIFIED" : "REQUIRED", live ? "SESSION ACTIVE" : "SESSION LOCKED"].map(
              (s, i) => (
                <li key={s} className="flex items-baseline gap-3">
                  <span className="text-fg-3">0{i + 1}</span>
                  <span className={i === 3 ? (live && connected ? "text-celadon" : "text-warn") : "text-fg-2"}>{s}</span>
                </li>
              ),
            )}
          </ol>
          <p className="mt-4 border-t border-line pt-3 text-xs text-fg-3">
            No proof, no authority: an invalid, expired or wrong-subject proof makes{" "}
            <span className="font-mono">grantSessionWithProof</span> revert, so no session exists.
          </p>
        </div>
      </div>
    </section>
  );
}
