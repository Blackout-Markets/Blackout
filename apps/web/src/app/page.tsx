import Link from "next/link";
import { HeroPool } from "@/components/landing/hero-pool";
import { SealConsole } from "@/components/landing/seal-console";
import { SiteHeader } from "@/components/site-header";
import { HowItGoesDark } from "@/components/landing/how-it-goes-dark";
import { MARKETS } from "@/lib/markets";
import { PolicyGate } from "@/components/landing/policy-gate";
import { DeployedContracts } from "@/components/landing/deployed-contracts";
import { SiteFooter } from "@/components/site-footer";

const FACTS = [
  ["4663", "Mainnet live"],
  [String(MARKETS.length), "Stock Tokens"],
  ["ZK", "UltraHonk proofs"],
  ["0 bps", "Protocol fee"],
] as const;

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main className="flex-1">
        <section className="px-3 pt-3 lg:px-4 lg:pt-4">
          <HeroPool />
        </section>

        <section className="mx-auto mt-3 max-w-[1440px] px-3 lg:mt-4 lg:px-4">
          <dl className="grid gap-px overflow-hidden rounded-[14px] border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
            {FACTS.map(([value, label]) => (
              <div key={label} className="flex flex-col bg-ink-925 px-8 py-8">
                <dd className="display text-[clamp(2rem,3vw,2.6rem)]">{value}</dd>
                <dt className="label mt-3">{label}</dt>
              </div>
            ))}
          </dl>
        </section>

        <div className="mx-auto max-w-[1440px] px-6 lg:px-10">
          <section className="py-28">
            <div className="mb-10 flex items-end justify-between gap-6">
              <h2 className="display text-[clamp(2.4rem,4.4vw,4rem)]">Seal a trade.</h2>
              <span className="label">Try it ↓</span>
            </div>
            <SealConsole />
          </section>

          <section className="border-t border-line py-28">
            <div className="mb-10 flex items-end justify-between gap-6">
              <h2 className="display text-[clamp(2.4rem,4.4vw,4rem)]">The policy holds the keys.</h2>
              <span className="label">Agents · on-chain limits</span>
            </div>
            <PolicyGate />
          </section>

          <section className="border-t border-line py-28">
            <h2 className="display mb-10 text-[clamp(2.4rem,4.4vw,4rem)]">Three steps. One public.</h2>
            <HowItGoesDark />
            <div className="mt-16 flex gap-3">
              <Link href="/markets" className="btn-signal">Open the app</Link>
              <Link href="/developers" className="btn-ghost">Build an agent</Link>
            </div>
          </section>

          {/* ── Deployed contracts (read from contracts/deployments) ── */}
          <DeployedContracts />
        </div>
      </main>

      <SiteFooter />
    </>
  );
}
