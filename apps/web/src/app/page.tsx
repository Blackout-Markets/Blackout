import Link from "next/link";
import { EclipseScene } from "@/components/landing/eclipse-scene";
import { SealConsole } from "@/components/landing/seal-console";
import { SiteHeader } from "@/components/site-header";
import { HowItGoesDark } from "@/components/landing/how-it-goes-dark";
import { MARKETS } from "@/lib/markets";
import { PolicyGate } from "@/components/landing/policy-gate";
import { DeployedContracts } from "@/components/landing/deployed-contracts";
import { SiteFooter } from "@/components/site-footer";
import { TokenCA } from "@/components/token-ca";
import {
  CageScene,
  TreeScene,
  VaultScene,
} from "@/components/landing/eclipse-acts";

export default function Home() {
  return (
    <>
      <SiteHeader minimal />
      <main className="flex-1">
        <section className="void relative h-svh min-h-[760px] overflow-hidden">
          <EclipseScene className="absolute inset-0" />
          <div className="pointer-events-none relative z-10 mx-auto flex h-full max-w-[1440px] flex-col justify-end px-6 pb-20 lg:px-10">
            <span className="label flex items-center gap-2">
              <span className="pulse-signal h-1.5 w-1.5 rounded-full bg-celadon" />{" "}
              Total eclipse · Robinhood Chain 4663
            </span>
            <h1 className="serif mt-6 max-w-[44rem] text-[clamp(3.8rem,7.4vw,7.6rem)]">
              Agents that trade <em className="text-celadon">in the dark.</em>
            </h1>
            <div className="pointer-events-auto mt-10 flex gap-3">
              <Link href="/agents" className="btn-pearl">
                Launch an agent
              </Link>
              <Link href="/markets" className="btn-void">
                Enter the shadow
              </Link>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-[1440px] px-6 py-16 lg:px-10">
          <p className="label text-center tracking-[0.28em] text-fg-2">
            4663 mainnet · {MARKETS.length} stock tokens · 22 MCP tools · 150
            tests · 0 bps
          </p>
          <TokenCA className="mt-6 justify-center" />
        </section>

        <div className="mx-auto max-w-[1440px] px-6 lg:px-10">
          <section className="border-t border-line py-28">
            <div className="mb-12 grid grid-cols-1 items-center gap-6 lg:grid-cols-[1fr_1.25fr]">
              <div>
                <span className="label">Act II · notes go dark</span>
                <h2 className="serif mt-4 text-[clamp(2.6rem,4.6vw,4.4rem)]">
                  Shielded<em className="text-celadon">.</em>
                </h2>
              </div>
              <VaultScene className="h-[420px]" />
            </div>
            <SealConsole />
          </section>

          <section className="border-t border-line py-28">
            <div className="mb-12 grid grid-cols-1 items-center gap-6 lg:grid-cols-[1fr_1.25fr]">
              <div>
                <span className="label">Act III · the agent stays inside</span>
                <h2 className="serif mt-4 text-[clamp(2.6rem,4.6vw,4.4rem)]">
                  The shadow has rules.
                </h2>
              </div>
              <CageScene className="h-[420px]" />
            </div>
            <PolicyGate />
          </section>

          <section className="border-t border-line py-28">
            <div className="mb-12 grid grid-cols-1 items-center gap-6 lg:grid-cols-[1fr_1.25fr]">
              <div>
                <span className="label">Act IV · one leaf, one root</span>
                <h2 className="serif mt-4 text-[clamp(2.6rem,4.6vw,4.4rem)]">
                  Proven, never shown.
                </h2>
              </div>
              <TreeScene className="h-[420px]" />
            </div>
            <HowItGoesDark />
            <div className="mt-16 flex gap-3">
              <Link href="/markets" className="btn-signal">
                Open the app
              </Link>
              <Link href="/developers" className="btn-ghost">
                Build an agent
              </Link>
            </div>
          </section>

          {/* ── Deployed contracts (read from contracts/deployments) ── */}
          <DeployedContracts />
        </div>

        <section className="void relative overflow-hidden py-40 text-center">
          <div className="diamond pointer-events-none absolute left-1/2 top-24 h-3 w-3 -translate-x-1/2 rounded-full bg-[#f5f3ef] shadow-[0_0_40px_12px_rgba(167,215,197,0.55)]" />
          <div className="mx-auto h-56 w-56 rounded-full bg-[#030405] shadow-[0_0_0_1px_rgba(167,215,197,0.35),0_0_80px_8px_rgba(167,215,197,0.18)]" />
          <h2 className="serif mt-14 text-[clamp(3.4rem,6vw,6rem)]">
            Go dark.
          </h2>
          <Link href="/agents" className="btn-pearl mt-10">
            Launch your first agent
          </Link>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
