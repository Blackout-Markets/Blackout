import Link from "next/link";
import { findBySymbol } from "@blackout/market-data";
import { SiteHeader } from "@/components/site-header";
import { PrivacyBadge } from "@/components/privacy-badge";
import { MARKETS } from "@/lib/markets";

const FLOW = [
  ["01", "Shielded Intent", "Size and limit committed, not published."],
  ["02", "Private RFQ", "Quotes encrypted to the RFQ owner; relay sees ciphertext."],
  ["03", "Policy check", "Agent session scoped by market, limits, expiry."],
  ["04", "Proof gate", "Funding / authorization verified onchain."],
  ["05", "Settlement", "Atomic, non-custodial escrow on Robinhood Chain."],
  ["06", "Proof receipt", "Verifiable record without exposing private terms."],
] as const;

const FEATURED = ["NVDA", "AAPL", "MSFT", "TSLA", "META", "AMZN", "GOOGL", "SPY", "QQQ"];

export default function Landing() {
  const featured = FEATURED.map((s) => findBySymbol(MARKETS, 4663, s)).filter((m) => m !== undefined);

  return (
    <>
      <SiteHeader />
      <main className="flex-1">
        <section className="relative overflow-hidden border-b border-line">
          <div aria-hidden className="grid-bg absolute inset-0" />
          <div className="relative mx-auto grid max-w-7xl gap-14 px-6 py-24 lg:grid-cols-[1.15fr_1fr] lg:py-32">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.25em] text-celadon/80">Robinhood Chain · Testnet 46630</p>
              <h1 className="mt-6 text-5xl font-semibold leading-[1.02] tracking-tight md:text-7xl">
                Private, Proof-Native Settlement for Autonomous Markets
              </h1>
              <p className="mt-6 max-w-xl text-lg text-fg-2">
                Shielded settlement for AI agents, programmable agreements, and tokenized stocks.
              </p>
              <div className="mt-10 flex flex-wrap gap-3">
                <Link href="/markets" className="h-11 rounded-md bg-signal px-6 font-mono text-sm leading-[2.75rem] text-white hover:bg-signal-deep">
                  Launch App
                </Link>
                <Link href="/status" className="h-11 rounded-md border border-line-strong px-6 font-mono text-sm leading-[2.75rem] text-fg hover:bg-ink-900">
                  System Status
                </Link>
                <Link href="/developers" className="h-11 px-2 font-mono text-sm leading-[2.75rem] text-fg-2 hover:text-fg">
                  Connect Agent →
                </Link>
              </div>
            </div>

            {/* Settlement-state object (static in M0; becomes live state in later milestones) */}
            <div className="rounded-xl border border-line bg-ink-900/80 p-6 font-mono text-xs backdrop-blur">
              <div className="flex items-center justify-between text-fg-3">
                <span>SETTLEMENT · PREVIEW</span>
                <span className="rounded border border-line px-1.5 py-0.5 text-[10px]">ILLUSTRATIVE</span>
              </div>
              <dl className="mt-6 space-y-3">
                {[
                  ["Agent", <span key="a" className="text-fg">AGENT 07 · policy-bound</span>],
                  ["Market", <span key="m" className="text-fg">NVDA / USDG</span>],
                  ["Side", <span key="s" className="text-fg">BUY</span>],
                  ["Size", <span key="z" className="redacted inline-block w-28">0000000</span>],
                  ["Limit", <span key="l" className="redacted inline-block w-20">00000</span>],
                  ["Funding proof", <span key="f" className="text-fg-3">awaiting verifier · M4</span>],
                  ["State", <span key="t" className="text-signal">PENDING</span>],
                ].map(([k, v]) => (
                  <div key={k as string} className="flex items-center justify-between border-b border-line pb-3 last:border-0">
                    <dt className="text-fg-3">{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-6 py-20">
          <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">Intent → proof → settlement</h2>
          <ol className="mt-10 grid gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-3">
            {FLOW.map(([n, t, d]) => (
              <li key={n} className="bg-ink-950 p-6">
                <p className="font-mono text-xs text-celadon">{n}</p>
                <p className="mt-3 font-medium">{t}</p>
                <p className="mt-2 text-sm text-fg-2">{d}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="border-y border-line bg-ink-900/40">
          <div className="mx-auto max-w-7xl px-6 py-20">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">Tokenized markets</h2>
              <Link href="/markets" className="font-mono text-xs text-celadon hover:underline">
                All {MARKETS.length} canonical Stock Tokens →
              </Link>
            </div>
            <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-9">
              {featured.map((m) => (
                <div key={m.tokenAddress} className="rounded-md border border-line bg-ink-950 p-3">
                  <p className="font-mono text-sm text-fg">{m.symbol}</p>
                  <p className="mt-1 truncate text-[11px] text-fg-3">{m.name}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-6 py-20">
          <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">What is private today</h2>
          <p className="mt-4 max-w-2xl text-fg-2">
            Privacy labels only appear once the underlying cryptography is live. Current state:
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <PrivacyBadge mode="PRIVATE_COORDINATION" />
            <PrivacyBadge mode="SHIELDED_SETTLEMENT" />
            <PrivacyBadge mode="BLACKOUT" />
          </div>
        </section>
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-7xl justify-between px-6 py-6 font-mono text-[11px] text-fg-3">
          <span>BLACKOUT · testnet build · not audited</span>
          <span>Stock Token data: Robinhood canonical registry</span>
        </div>
      </footer>
    </>
  );
}
