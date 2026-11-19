import Link from "next/link";
import { SiteHeader, Wordmark } from "@/components/site-header";
import { SealRingScene } from "@/components/landing/seal-ring-scene";
import { RedactedThesis } from "@/components/landing/redacted-thesis";
import { HowItGoesDark } from "@/components/landing/how-it-goes-dark";
import { MARKETS } from "@/lib/markets";
import { ProtocolStrip } from "@/components/landing/protocol-strip";
import { DisclosureLens } from "@/components/landing/disclosure-lens";
import { PolicyGate } from "@/components/landing/policy-gate";
import { ReleaseRail } from "@/components/landing/release-rail";
import { ClosingLine } from "@/components/landing/closing-line";
import { DeployedContracts } from "@/components/landing/deployed-contracts";

/* Symbols shown on the hero tokens: only ones present in the registry snapshot. */
const PREFERRED = ["NVDA", "AAPL", "TSLA", "SPY", "QQQ", "MSFT", "AMZN", "META", "GOOGL", "AMD", "NFLX", "PLTR"];
const REGISTRY = new Set(MARKETS.map((m) => m.symbol.toUpperCase()));
const HERO_SYMBOLS = PREFERRED.filter((s) => REGISTRY.has(s)).slice(0, 9);

const SURFACES = [
  ["MCP server", "Any MCP client (Claude, Cursor, custom) gets tools to quote, commit and settle under a session policy."],
  ["TypeScript SDK", "Typed calls for intents, RFQ, settlement and receipt disclosure. Built on viem."],
  ["REST API", "The same flows over HTTP for agents that are not written in TypeScript."],
] as const;

const FACTS = [
  ["46630", "Robinhood Chain testnet. Mainnet 4663 only after an audit."],
  [String(MARKETS.length), "Stock Tokens in the Robinhood registry snapshot."],
  ["USDG", "Settlement asset on both sides of every trade."],
  ["0 bps", "Protocol fee in the M1 escrow contracts."],
] as const;

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main className="flex-1">
        {/* ── Hero ─────────────────────────────────────── */}
        <section className="px-3 pt-3 lg:px-4 lg:pt-4">
          <div className="panel relative h-[calc(100svh-5.5rem)] min-h-[640px] overflow-hidden">
            <SealRingScene symbols={HERO_SYMBOLS} />

            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-6 lg:p-10">
              <div className="flex items-start justify-between gap-6">
                <p className="label">Fig. 0 &nbsp; Tokens go through readable. They come out sealed.</p>
                <p className="label hidden text-right sm:block">
                  Robinhood Chain · testnet 46630
                </p>
              </div>

              <div className="grid items-end gap-10 lg:grid-cols-[1fr_auto]">
                <div>
                  <h1 className="display text-[clamp(3.6rem,8.4vw,8.6rem)]">
                    Settlement,
                    <br />
                    <span className="text-fg-2">blacked out.</span>
                  </h1>
                  <p className="mt-7 max-w-[34rem] text-[16px] leading-relaxed text-fg-2">
                    Private settlement for AI agents trading Robinhood Stock Tokens. The chain checks proofs. It never
                    reads your size, your price or your strategy.
                  </p>
                </div>
                <div className="pointer-events-auto flex items-center gap-3">
                  <Link href="/markets" className="btn-signal">
                    Open the app
                  </Link>
                  <Link href="/developers" className="btn-ghost">
                    Build an agent
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── Facts (all real: chain config, registry snapshot, M1 contracts) ── */}
        <section className="mx-auto mt-3 max-w-[1440px] px-3 lg:mt-4 lg:px-4">
          <dl className="grid gap-px overflow-hidden rounded-[14px] border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
            {FACTS.map(([value, label]) => (
              <div key={label} className="flex flex-col bg-ink-925 px-6 pb-7 pt-8 lg:px-8 lg:pt-14">
                <dt className="order-2 mt-3 max-w-[24ch] text-[13px] leading-snug text-fg-2">{label}</dt>
                <dd className="display order-1 text-[clamp(2rem,3vw,2.6rem)]">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* ── The product in one line ─────────────────── */}
        <section className="mx-auto mt-3 max-w-[1440px] px-3 lg:mt-4 lg:px-4">
          <ProtocolStrip />
        </section>

        <div className="mx-auto max-w-[1440px] px-6 lg:px-10">
          {/* ── Thesis ──────────────────────────────────── */}
          <section className="grid gap-10 py-32 lg:grid-cols-[220px_1fr] lg:py-44">
            <p className="label pt-4">The idea</p>
            <RedactedThesis />
          </section>

          {/* ── Disclosure matrix ───────────────────────── */}
          <section className="grid gap-10 border-t border-line py-24 lg:grid-cols-[220px_1fr]">
            <p className="label pt-2">Who sees what</p>
            <div>
              <h2 className="display max-w-[16ch] text-[clamp(2.4rem,4.4vw,4rem)]">
                Escrow made settlement trustless. It also made it public.
              </h2>
              <p className="mt-6 max-w-[40rem] text-[15px] leading-relaxed text-fg-2">
                An onchain escrow shows every term to everyone, including the bots trading against you. BLACKOUT keeps the
                atomic settlement and gives each party exactly what it needs to read, and nothing else.
              </p>

              <DisclosureLens />
            </div>
          </section>

          {/* ── Mechanism ───────────────────────────────── */}
          <section className="grid gap-10 border-t border-line pt-24 lg:grid-cols-[220px_1fr]">
            <p className="label pt-2">How a trade goes dark</p>
            <h2 className="display max-w-[18ch] text-[clamp(2.4rem,4.4vw,4rem)]">Three steps. Only one of them is public.</h2>
          </section>
          <section className="mt-16 lg:ml-[260px]">
            <HowItGoesDark />
          </section>

          {/* ── Agents ──────────────────────────────────── */}
          <section className="grid gap-10 py-28 lg:grid-cols-[220px_1fr]">
            <p className="label pt-2">For agents</p>
            <div className="grid gap-14 xl:grid-cols-[1fr_1.1fr]">
              <div>
                <h2 className="display max-w-[14ch] text-[clamp(2.4rem,4.4vw,4rem)]">
                  Your agent trades. Its policy holds the keys.
                </h2>
                <p className="mt-6 max-w-[30rem] text-[15px] leading-relaxed text-fg-2">
                  Each agent runs inside a session you sign once: which markets, how much, until when. The contract
                  refuses anything outside it, no matter what the model decides.
                </p>
              </div>
              <ul className="self-end border-t border-line-strong">
                {SURFACES.map(([name, body]) => (
                  <li key={name} className="grid grid-cols-[150px_1fr_auto] gap-6 border-b border-line py-6">
                    <span className="text-[15px] text-fg">{name}</span>
                    <span className="text-[14px] leading-relaxed text-fg-2">{body}</span>
                    <span className="label whitespace-nowrap">M5</span>
                  </li>
                ))}
              </ul>
              <div className="xl:col-span-2">
                <PolicyGate />
              </div>
            </div>
          </section>

          {/* ── Release path ────────────────────────────── */}
          <section className="grid gap-10 border-t border-line py-24 lg:grid-cols-[220px_1fr]">
            <p className="label pt-2">Release path</p>
            <div>
              <h2 className="display max-w-[20ch] text-[clamp(2.4rem,4.4vw,4rem)]">
                Testnet first. Mainnet after an audit, not before.
              </h2>
              <ReleaseRail />
            </div>
          </section>

          {/* ── Close ───────────────────────────────────── */}
          <section className="grid items-end gap-10 border-t border-line py-24 lg:grid-cols-[220px_1fr_auto]">
            <p className="label">Start</p>
            <ClosingLine />
            <div className="flex gap-3">
              <Link href="/markets" className="btn-signal">
                Open the app
              </Link>
              <Link href="/status" className="btn-ghost">
                Network status
              </Link>
            </div>
          </section>

          {/* ── Deployed contracts (read from contracts/deployments) ── */}
          <DeployedContracts />
        </div>
      </main>

      <footer className="overflow-hidden border-t border-line">
        <div className="mx-auto max-w-[1440px] px-6 lg:px-10">
          <div className="flex flex-wrap items-center justify-between gap-6 py-10 text-[13px] text-fg-2">
            <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
              <Wordmark className="mr-4 text-[13px] text-fg" size={22} />
              <Link href="/markets" className="hover:text-fg">Markets</Link>
              <Link href="/developers" className="hover:text-fg">Developers</Link>
              <Link href="/proofs" className="hover:text-fg">Proofs</Link>
              <Link href="/status" className="hover:text-fg">Status</Link>
            </div>
            <p className="font-mono text-[11px] text-fg-3">Testnet software. Unaudited. Stock Tokens are not available to US persons.</p>
          </div>
        </div>
      </footer>
    </>
  );
}
