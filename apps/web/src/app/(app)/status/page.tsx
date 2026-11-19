import type { Metadata } from "next";
import { PRIVACY_MODE_REQUIREMENTS, PrivacyMode } from "@blackout/schemas";
import { localAnvil, robinhoodMainnet, robinhoodTestnet } from "@blackout/chains";
import { PrivacyBadge } from "@/components/privacy-badge";
import { LIVE_CAPABILITIES, MILESTONES } from "@/lib/capabilities";
import { MARKETS, MARKETS_FETCHED_AT } from "@/lib/markets";
import { GovernancePanel } from "./governance-panel";
import { NetworkProbe } from "./network-probe";

export const metadata: Metadata = { title: "System status" };

export default function StatusPage() {
  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-12">
      <p className="font-mono text-xs uppercase tracking-wider text-fg-3">System</p>
      <h1 className="mt-2 text-4xl font-semibold tracking-tight">Status</h1>
      <p className="mt-3 max-w-2xl text-sm text-fg-2">
        What is live, what is planned. Privacy labels across BLACKOUT are derived from this table.
      </p>

      <section className="mt-10 grid gap-4 md:grid-cols-2">
        {[robinhoodTestnet, robinhoodMainnet].map((c) => (
          <div key={c.id} className="rounded-lg border border-line bg-ink-900 p-5">
            <p className="font-mono text-xs text-fg-3">CHAIN {c.id}</p>
            <p className="mt-1 text-lg">{c.name}</p>
            <NetworkProbe chainId={c.id} />
          </div>
        ))}
      </section>

      <section className="mt-10 rounded-lg border border-line">
        <h2 className="border-b border-line bg-ink-900 px-5 py-3 font-mono text-xs uppercase tracking-wider text-fg-3">
          Governance: guardian tightens instantly, everything else waits out the timelock
        </h2>
        <div className="divide-y divide-line">
          {[robinhoodTestnet.id, localAnvil.id].map((id) => (
            <GovernancePanel key={id} chainId={id} />
          ))}
        </div>
      </section>

      <section className="mt-10 rounded-lg border border-line">
        <h2 className="border-b border-line bg-ink-900 px-5 py-3 font-mono text-xs uppercase tracking-wider text-fg-3">
          Milestones
        </h2>
        <ul className="divide-y divide-line">
          {MILESTONES.map((m) => (
            <li key={m.id} className="flex items-center gap-4 px-5 py-3 text-sm">
              <span className="w-10 font-mono text-fg-3">{m.id}</span>
              <span className="flex-1">{m.name}</span>
              <span
                className={
                  "font-mono text-xs uppercase " +
                  (m.status === "live" ? "text-celadon" : m.status === "next" ? "text-signal" : "text-fg-3")
                }
              >
                {m.status}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-10 rounded-lg border border-line">
        <h2 className="border-b border-line bg-ink-900 px-5 py-3 font-mono text-xs uppercase tracking-wider text-fg-3">
          Privacy modes
        </h2>
        <ul className="divide-y divide-line">
          {PrivacyMode.options.map((mode) => (
            <li key={mode} className="flex flex-wrap items-center gap-4 px-5 py-3">
              <span className="w-64">
                <PrivacyBadge mode={mode} />
              </span>
              <span className="flex flex-wrap gap-2">
                {PRIVACY_MODE_REQUIREMENTS[mode].map((c) => (
                  <span
                    key={c}
                    className={
                      "rounded px-1.5 py-0.5 font-mono text-[11px] " +
                      (LIVE_CAPABILITIES.has(c) ? "bg-celadon-900 text-celadon" : "bg-ink-850 text-fg-3")
                    }
                  >
                    {c}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <p className="mt-8 font-mono text-xs text-fg-3">
        Market registry: {MARKETS.length} canonical Stock Tokens · snapshot {MARKETS_FETCHED_AT}
      </p>
    </main>
  );
}
