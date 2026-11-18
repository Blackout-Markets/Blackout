"use client";

import { useEffect, useState } from "react";
import { useInView } from "./use-in-view";

/**
 * "Who sees what" as a lens, not a comparison table. Left: one example trade the
 * way an onchain escrow shows it, to everyone. Right: the same trade under
 * BLACKOUT, seen through the eyes of the party you pick. Fields that party may
 * not read get blacked out; fields it may only verify show as proven.
 * Example values, not live data. Target design across M2 to M4.
 */
type Vis = "open" | "hidden" | "proof";
const PARTIES = ["Public chain", "Counterparty", "Your auditor"] as const;
type Party = (typeof PARTIES)[number];

const FIELDS: { name: string; value: string; vis: Record<Party, Vis> }[] = [
  { name: "Stock", value: "NVDA", vis: { "Public chain": "hidden", Counterparty: "open", "Your auditor": "open" } },
  { name: "Side", value: "Buy", vis: { "Public chain": "hidden", Counterparty: "open", "Your auditor": "open" } },
  { name: "Size", value: "40 shares", vis: { "Public chain": "hidden", Counterparty: "open", "Your auditor": "open" } },
  { name: "Limit price", value: "184.20 USDG", vis: { "Public chain": "hidden", Counterparty: "hidden", "Your auditor": "open" } },
  { name: "Agent identity", value: "agent α · desk 3", vis: { "Public chain": "hidden", Counterparty: "proof", "Your auditor": "open" } },
  { name: "Policy that allowed it", value: "session #12, cap 10k", vis: { "Public chain": "proof", Counterparty: "proof", "Your auditor": "open" } },
  { name: "Settled", value: "yes, atomically", vis: { "Public chain": "open", Counterparty: "open", "Your auditor": "open" } },
];

const PROOF_TEXT: Record<string, string> = {
  "Agent identity": "proven: authorized agent",
  "Policy that allowed it": "proven: within policy",
};

function Value({ text, hidden, delay }: { text: string; hidden: boolean; delay: number }) {
  return (
    <span className="relative inline-block font-mono text-[13px] text-fg">
      <span>{text}</span>
      <span
        aria-hidden
        className="absolute inset-x-[-4px] inset-y-[1px] origin-left bg-paper"
        style={{
          transform: `scaleX(${hidden ? 1 : 0})`,
          transition: `transform 480ms cubic-bezier(.7,0,.2,1) ${delay}ms`,
        }}
      />
      {hidden && <span className="sr-only"> (hidden)</span>}
    </span>
  );
}

export function DisclosureLens() {
  const [ref, inView] = useInView<HTMLDivElement>("0px 0px -25% 0px");
  const [party, setParty] = useState<Party>("Public chain");
  const [pinned, setPinned] = useState(false);

  // Cycle through the parties until the visitor picks one.
  useEffect(() => {
    if (!inView || pinned) return;
    const id = setInterval(() => setParty((p) => PARTIES[(PARTIES.indexOf(p) + 1) % PARTIES.length]), 3800);
    return () => clearInterval(id);
  }, [inView, pinned]);

  return (
    <div ref={ref} className="mt-14 grid min-w-0 gap-px overflow-hidden rounded-[14px] border border-line bg-line lg:grid-cols-2">
      {/* Escrow today */}
      <div className="min-w-0 bg-ink-950 p-6 lg:p-8">
        <div className="flex h-9 items-center justify-between">
          <span className="label">Onchain escrow today</span>
          <span className="font-mono text-[11px] text-fg-3">seen by: everyone</span>
        </div>
        <dl className="mt-6 border-t border-line">
          {FIELDS.map((f) => (
            <div key={f.name} className="grid grid-cols-[1fr_auto] items-center border-b border-line py-[14px]">
              <dt className="text-[14px] text-fg-2">{f.name}</dt>
              <dd className="font-mono text-[13px] text-fg-2">{f.name === "Policy that allowed it" ? "not enforced" : f.value}</dd>
            </div>
          ))}
        </dl>
      </div>

      {/* BLACKOUT, through a lens */}
      <div className="min-w-0 bg-ink-925 p-6 lg:p-8">
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
          <span className="label text-fg">BLACKOUT</span>
          <div role="tablist" aria-label="Seen by" className="flex flex-wrap items-center gap-1">
            <span className="mr-2 font-mono text-[11px] text-fg-3">seen by:</span>
            {PARTIES.map((p) => (
              <button
                key={p}
                role="tab"
                aria-selected={party === p}
                onClick={() => {
                  setParty(p);
                  setPinned(true);
                }}
                className={
                  "h-8 rounded-[5px] px-3 font-mono text-[11px] transition-colors " +
                  (party === p ? "bg-paper text-ink-950" : "text-fg-2 hover:text-fg")
                }
              >
                {p}
              </button>
            ))}
          </div>
        </div>
        <dl className="mt-6 border-t border-line">
          {FIELDS.map((f, i) => {
            const v = inView ? f.vis[party] : "open";
            return (
              <div key={f.name} className="grid grid-cols-[1fr_auto] items-center border-b border-line py-[14px]">
                <dt className="text-[14px] text-fg">{f.name}</dt>
                <dd key={v} className="flip-in" style={{ animationDelay: `${i * 55}ms` }}>
                  {v === "proof" ? (
                    <span className="font-mono text-[13px] text-celadon">{PROOF_TEXT[f.name]}</span>
                  ) : (
                    <Value text={f.value} hidden={v === "hidden"} delay={i * 70} />
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
      <p className="bg-ink-950 px-6 py-4 font-mono text-[11px] text-fg-3 lg:col-span-2 lg:px-8">
        Example trade, not live data. Target design: private coordination in M2, shielded settlement in M3, proof gates and
        receipts in M4.
      </p>
    </div>
  );
}
