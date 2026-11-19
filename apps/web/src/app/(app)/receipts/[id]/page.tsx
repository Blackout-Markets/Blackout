import type { Metadata } from "next";
import Link from "next/link";
import { chainById, explorerAddressUrl } from "@blackout/chains";
import type { BlackoutReceipt } from "@blackout/schemas";
import { lookupReceipt, parseChainId } from "@/lib/server/receipts";

export const metadata: Metadata = { title: "Receipt" };
export const dynamic = "force-dynamic";

const PROOF_LABEL: Record<string, string> = {
  FUNDING: "Funding Proof",
  OWNERSHIP: "Ownership Proof",
  ELIGIBILITY: "Eligibility",
  CREDENTIAL: "Credential",
  AGENT_AUTHORIZATION: "Authorization",
  SETTLEMENT_DEPENDENCY: "Settlement Dependency",
  PRICE_LIMIT: "Price Limit",
  SHIELDED_TRANSACT: "Shielded Note Proof",
};

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-8)}`;

function txUrl(chainId: number, tx: string) {
  const base = chainById(chainId)?.blockExplorers?.default.url;
  return base ? `${base}/tx/${tx}` : undefined;
}

function Row({ label, value, tone = "ok" }: { label: string; value: string; tone?: "ok" | "muted" | "warn" }) {
  const color = tone === "ok" ? "text-celadon" : tone === "warn" ? "text-warn" : "text-fg-2";
  return (
    <li className="flex items-center justify-between gap-6 px-5 py-3 font-mono text-sm">
      <span className="text-fg-2">{label}</span>
      <span className={color}>{value}</span>
    </li>
  );
}

function Hash({ label, value, href }: { label: string; value?: string; href?: string }) {
  if (!value) return null;
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
      <dt className="font-mono text-xs uppercase tracking-wider text-fg-3">{label}</dt>
      <dd className="font-mono text-xs text-fg-2" title={value}>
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

function ReceiptCard({ r }: { r: BlackoutReceipt }) {
  const shielded = r.termsVisibility === "SHIELDED";
  return (
    <>
      <section className="mt-8 rounded-lg border border-line">
        <h2 className="border-b border-line bg-ink-900 px-5 py-3 font-mono text-xs uppercase tracking-wider text-fg-3">
          BLACKOUT Receipt
        </h2>
        <ul className="divide-y divide-line">
          <Row label="Settlement" value="FINAL ✓" />
          {r.verifiedProofs.map((p) => (
            <Row key={p.proofId} label={PROOF_LABEL[p.type] ?? `Proof ${short(p.type)}`} value="VERIFIED ✓" />
          ))}
          <Row
            label="Conditions"
            value={r.conditionCount ? `SATISFIED ✓ (${r.conditionCount})` : "NONE · atomic swap"}
            tone={r.conditionCount ? "ok" : "muted"}
          />
          <Row
            label="Terms"
            value={shielded ? "SHIELDED" : "COMMITTED · public calldata"}
            tone={shielded ? "ok" : "warn"}
          />
        </ul>
      </section>

      <section className="mt-6 rounded-lg border border-line bg-ink-900 p-5">
        <dl className="divide-y divide-line/50">
          <Hash label="Settlement id" value={r.settlementId} />
          <Hash label="Transaction" value={r.txHash} href={txUrl(r.chainId, r.txHash)} />
          <Hash label="Module" value={r.module} href={explorerAddressUrl(r.chainId, r.module)} />
          <Hash label="Market asset" value={r.market} href={r.market && explorerAddressUrl(r.chainId, r.market)} />
          <Hash label="Condition commitment" value={r.conditionCommitment} />
          <Hash label="Terms commitment" value={r.privateTermsCommitment} />
          <Hash label="Receipt hash" value={r.receiptHash} />
          {r.verifiedProofs.map((p) => (
            <Hash key={p.proofId} label={`Verifier · ${p.type.length > 30 ? "custom" : p.type}`} value={p.verifier} href={explorerAddressUrl(r.chainId, p.verifier)} />
          ))}
        </dl>
        <p className="mt-4 font-mono text-xs text-fg-3">
          Chain {r.chainId} · block {r.blockNumber} · {new Date(r.timestamp * 1000).toISOString()}
        </p>
      </section>

      <p className="mt-6 text-sm text-fg-2">
        Rebuilt from chain data on every load. Machine-readable:{" "}
        <a
          href={`/api/receipts/${r.settlementId}?chainId=${r.chainId}`}
          className="font-mono text-celadon underline-offset-4 hover:underline"
        >
          /api/receipts/{short(r.settlementId)}
        </a>
      </p>
    </>
  );
}

export default async function ReceiptPage({ params, searchParams }: PageProps<"/receipts/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const chainId = parseChainId(typeof sp.chainId === "string" ? sp.chainId : undefined);
  const result = chainId === undefined ? { ok: false as const, status: 400, error: "unsupported chainId" } : await lookupReceipt(chainId, id);

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-12">
      <p className="font-mono text-xs uppercase tracking-wider text-fg-3">Proof receipt</p>
      <h1 className="mt-2 break-all font-mono text-2xl tracking-tight">{short(id)}</h1>
      {result.ok ? (
        <ReceiptCard r={result.receipt} />
      ) : (
        <div className="mt-8 rounded-lg border border-line bg-ink-900 p-6">
          <p className="font-mono text-xs text-fg-3">NO RECEIPT</p>
          <p className="mt-2 font-mono text-sm text-fg">{result.error}</p>
          <p className="mt-4 text-sm text-fg-2">
            A receipt exists only after the settlement emitted SettlementReceipt onchain. See{" "}
            <Link href="/status" className="text-celadon underline-offset-4 hover:underline">
              system status
            </Link>
            .
          </p>
        </div>
      )}
    </main>
  );
}
