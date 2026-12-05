import type { Metadata } from "next";
import { explorerAddressUrl } from "@blackout/chains";
import { PROOF_REGISTRY_ABI, PROOF_TYPE_LABELS, checkProof, proofTypeId, type ProofCheck } from "@blackout/proofs";
import type { ProofType } from "@blackout/schemas";
import type { Address, Hex } from "viem";
import { clientFor, parseChainId, receiptContracts } from "@/lib/server/receipts";
import { zkpassConfig } from "@/lib/server/api";
import { zkpassStatus } from "@blackout/api";
import { ZkPassVerify } from "@/components/proofs/zkpass-verify";

export const metadata: Metadata = { title: "Proof Center" };
export const dynamic = "force-dynamic";

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO = "0x0000000000000000000000000000000000000000";
const TYPES = Object.keys(PROOF_TYPE_LABELS) as ProofType[];
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-8)}`;

type TypeRow = { type: ProofType; id: Hex; registered: boolean; active: boolean };

async function loadTypes(chainId: number, registry: Address): Promise<TypeRow[] | string> {
  const client = clientFor(chainId);
  if (!client) return "no RPC for this chain";
  try {
    return await Promise.all(
      TYPES.map(async (type) => {
        const id = proofTypeId(type);
        const [verifier, active] = await client.readContract({
          address: registry,
          abi: PROOF_REGISTRY_ABI,
          functionName: "proofTypes",
          args: [id],
        });
        const registered = verifier !== ZERO;
        return { type, id, registered, active: registered && active };
      }),
    );
  } catch (e) {
    console.error("proof types", e);
    return "chain read failed";
  }
}

function Addr({ chainId, label, value }: { chainId: number; label: string; value?: string }) {
  if (!value) return null;
  const href = explorerAddressUrl(chainId, value);
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
      <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{label}</dt>
      <dd className="font-mono text-xs" title={value}>
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className="text-celadon underline-offset-4 hover:underline">
            {short(value)}
          </a>
        ) : (
          short(value)
        )}
      </dd>
    </div>
  );
}

function Field({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 py-1.5">
      <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{label}</dt>
      <dd className={`font-mono text-xs ${tone ?? "text-fg-2"}`} title={value}>
        {value}
      </dd>
    </div>
  );
}

export default async function Page({ searchParams }: PageProps<"/proofs">) {
  const sp = await searchParams;
  const chainId = parseChainId(typeof sp.chainId === "string" ? sp.chainId : undefined);
  const contracts = chainId === undefined ? undefined : await receiptContracts(chainId);
  const registry = contracts?.proofRegistry;

  const qType = typeof sp.type === "string" && sp.type in PROOF_TYPE_LABELS ? (sp.type as ProofType) : undefined;
  const qInputs = typeof sp.inputs === "string" ? sp.inputs.split(/[\s,]+/).filter(Boolean).slice(0, 64) : [];
  let check: ProofCheck | string | undefined;
  if (chainId !== undefined && registry && qType && qInputs.length) {
    const client = clientFor(chainId);
    if (!qInputs.every((x) => HEX32.test(x))) check = "public inputs must be 32-byte hex values";
    else if (!client) check = "no RPC for this chain";
    else {
      try {
        check = await checkProof(client, registry, proofTypeId(qType), qInputs as Hex[]);
      } catch (e) {
        console.error("proof check", e);
        check = "chain read failed";
      }
    }
  }
  const types = chainId !== undefined && registry ? await loadTypes(chainId, registry) : undefined;
  const zk = chainId !== undefined ? await zkpassStatus(zkpassConfig, chainId) : undefined;

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <p className="font-mono text-xs uppercase tracking-wider text-fg-3">Module · M4</p>
      <h1 className="mt-2 text-3xl tracking-tight">Proof Center</h1>
      <p className="mt-3 text-sm text-fg-2">
        Settlements can be gated on zero-knowledge proofs: funding, eligibility, authorization, price limits. ProofRegistry
        verifies each proof once onchain. A gated settlement cannot finalize with an invalid, expired, revoked, wrongly
        bound or replayed proof.  
      </p>

      {chainId === undefined || !contracts || !registry ? (
        <div className="mt-8 rounded-lg border border-line bg-ink-900 p-6">
          <p className="font-mono text-xs text-fg-3">NOT DEPLOYED</p>
          <p className="mt-2 text-sm text-fg-2">ProofRegistry is not deployed on this chain.</p>
        </div>
      ) : (
        <>
          <section className="mt-8 rounded-lg border border-line">
            <h2 className="border-b border-line bg-ink-900 px-5 py-3 font-mono text-xs uppercase tracking-wider text-fg-3">
              Proof types · chain {chainId}
            </h2>
            {typeof types === "string" || !types ? (
              <p className="px-5 py-4 font-mono text-sm text-warn">{types ?? "unavailable"}</p>
            ) : (
              <ul className="divide-y divide-line">
                {types.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 font-mono text-sm">
                    <span className="text-fg">{t.type}</span>
                    <span className={t.active ? "text-celadon" : "text-fg-3"}>
                      {t.registered ? (t.active ? "ACTIVE" : "DISABLED") : "NOT REGISTERED"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {zk && (
            <section className="mt-6 rounded-lg border border-line" data-testid="zkpass">
              <div className="border-b border-line bg-ink-900 px-5 py-3">
                <h2 className="font-mono text-xs uppercase tracking-wider text-fg-3">External proofs · zkPass · zkTLS</h2>
              </div>
              <div className="p-5">
                <p className="serif text-2xl">
                  Private facts. <em className="text-celadon">Executable proof.</em>
                </p>
                <p className="mt-2 text-sm text-fg-2">
                  zkPass TransGate proves a fact about a private HTTPS account (for example a balance threshold) without
                  revealing the value. BLACKOUT checks the zkPass signatures on chain and can gate a settlement or an agent
                  session on that proof.
                </p>
                <dl className="mt-4 rounded border border-line">
                  {(
                    [
                      ["TransGate", zk.modules.transgate],
                      ["On-chain verifier", zk.modules.onchainVerifier],
                      ["Proof-gated settlement", zk.modules.proofGatedSettlement],
                      ["Proof-gated agent authority", zk.modules.proofGatedAgentAuthority],
                      ["Raw data stored", "NO"],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2 last:border-0">
                      <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{k}</dt>
                      <dd className={`font-mono text-xs ${v === "LIVE" || v === "CONNECTED" || v === "NO" ? "text-celadon" : "text-fg-3"}`}>{v}</dd>
                    </div>
                  ))}
                </dl>
                <details className="mt-4 rounded border border-line px-4 py-3">
                  <summary className="cursor-pointer font-mono text-xs uppercase tracking-wider text-fg-2">What BLACKOUT can see</summary>
                  <ul className="mt-3 grid gap-1 font-mono text-xs">
                    <li className="text-celadon">✓ proof status and the schema&apos;s predicate</li>
                    <li className="text-celadon">✓ schema id, task id, proof timestamp</li>
                    <li className="text-celadon">✓ the wallet the proof is bound to</li>
                    <li className="text-fg-3">✕ raw private account data or exact balance</li>
                    <li className="text-fg-3">✕ source or login credentials</li>
                  </ul>
                </details>
                <ZkPassVerify chainId={chainId!} appId={zkpassConfig.appId ?? null} schemas={zkpassConfig.schemas} />
                <p className="mt-4 font-mono text-[11px] text-fg-3">
                  Source: contracts/src/proofs/zkpass · docs/ZKPASS_INTEGRATION.md
                </p>
              </div>
            </section>
          )}

          <section className="mt-6 rounded-lg border border-line p-5">
            <h2 className="font-mono text-xs uppercase tracking-wider text-fg-3">Check a proof</h2>
            <form method="get" className="mt-4 grid gap-3">
              <input type="hidden" name="chainId" value={chainId} />
              <select
                name="type"
                defaultValue={qType ?? "FUNDING"}
                className="rounded border border-line bg-ink-900 px-3 py-2 font-mono text-sm"
              >
                {TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <textarea
                name="inputs"
                rows={3}
                defaultValue={qInputs.join("\n")}
                placeholder="public inputs, one 32-byte hex per line"
                className="rounded border border-line bg-ink-900 px-3 py-2 font-mono text-xs"
              />
              <button
                type="submit"
                className="justify-self-start rounded border border-line px-4 py-2 font-mono text-sm hover:border-celadon"
              >
                Check onchain
              </button>
            </form>
            {check !== undefined &&
              (typeof check === "string" ? (
                <p className="mt-4 font-mono text-sm text-warn">{check}</p>
              ) : (
                <dl className="mt-4" data-testid="proof-check">
                  <Field label="Status" value={check.status} tone={check.valid ? "text-celadon" : "text-warn"} />
                  <Field label="Proof id" value={short(check.proofId)} />
                  {check.expiresAt > 0n && (
                    <Field label="Expires" value={new Date(Number(check.expiresAt) * 1000).toISOString()} />
                  )}
                  <Addr chainId={chainId} label="Submitter" value={check.submitter} />
                </dl>
              ))}
          </section>

          <section className="mt-6 rounded-lg border border-line p-5">
            <h2 className="font-mono text-xs uppercase tracking-wider text-fg-3">Contracts</h2>
            <dl className="mt-3">
              <Addr chainId={chainId} label="ProofRegistry" value={registry} />
              <Addr chainId={chainId} label="ProofCondition" value={contracts.proofCondition} />
              <Addr chainId={chainId} label="AgreementEngine" value={contracts.engine} />
            </dl>
            <p className="mt-4 text-sm text-fg-2">
              Settled deals have a public receipt at <span className="font-mono">/receipts/&lt;settlementId&gt;</span>.
            </p>
          </section>
        </>
      )}
    </main>
  );
}
