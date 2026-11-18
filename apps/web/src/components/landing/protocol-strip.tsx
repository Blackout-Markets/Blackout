"use client";

import { useEffect, useState } from "react";
import { prefersReducedMotion, useVisible } from "./use-in-view";

/**
 * The whole product in one line, directly under the hero: four stations and one
 * order travelling through them. Its terms are readable at the agent, become a
 * redaction bar once committed, stay a bar through the proof check, and what the
 * chain finally shows is a receipt. Diagram of the mechanism, not live data.
 */
const STATIONS = [
  { k: "01", title: "Agent", note: "decides: buy NVDA, size, limit" },
  { k: "02", title: "Sealed intent", note: "only a commitment is posted" },
  { k: "03", title: "Proof check", note: "policy, funds, price band" },
  { k: "04", title: "Settled", note: "atomic. public sees a receipt" },
] as const;

const TERMS = ["BUY", "NVDA", "40", "≤ LIMIT"] as const;

export function ProtocolStrip() {
  const [ref, visible] = useVisible<HTMLDivElement>();
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (!visible) return;
    const ms = prefersReducedMotion() ? 3600 : 1700;
    const id = setInterval(() => setStep((s) => (s + 1) % STATIONS.length), ms);
    return () => clearInterval(id);
  }, [visible]);

  return (
    <div ref={ref} className="relative border-y border-line">
      <ol className="grid grid-cols-2 lg:grid-cols-4">
        {STATIONS.map((s, i) => {
          const active = i === step;
          const done = i < step;
          return (
            <li
              key={s.k}
              className={
                "relative flex min-h-[148px] flex-col justify-between gap-6 px-6 py-6 lg:px-8 " +
                (i > 0 ? "lg:border-l lg:border-line " : "") +
                (i % 2 === 1 ? "border-l border-line lg:border-l " : "") +
                (i > 1 ? "border-t border-line lg:border-t-0" : "")
              }
            >
              <div className="flex flex-col gap-2">
                <span className={"label transition-colors duration-300 " + (active ? "text-fg" : "")}>
                  {s.k} &nbsp;{s.title}
                </span>
                <span className="text-[13px] text-fg-3">{s.note}</span>
              </div>

              {/* The order, as each station sees it */}
              <div
                className="flex h-7 items-center gap-2 transition-opacity duration-500"
                style={{ opacity: i <= step ? 1 : 0.18 }}
                aria-hidden
              >
                {i === 3 ? (
                  <span
                    className={
                      "font-mono text-[12px] transition-opacity duration-500 " +
                      (active || done ? "text-celadon opacity-100" : "text-fg-3 opacity-40")
                    }
                  >
                    receipt 0x… · proof ok
                  </span>
                ) : (
                  TERMS.map((t, j) => (
                    <span key={t} className="relative font-mono text-[13px] text-fg-2">
                      <span className={i === 0 && active ? "text-fg" : ""}>{t}</span>
                      <span
                        className="absolute inset-x-[-3px] inset-y-[3px] origin-left bg-paper"
                        style={{
                          transform: `scaleX(${i > 0 && i <= step ? 1 : 0})`,
                          transition: `transform 520ms cubic-bezier(.7,0,.2,1) ${active ? j * 90 : 0}ms`,
                        }}
                      />
                    </span>
                  ))
                )}
              </div>

              {/* progress tick */}
              <span
                className="absolute inset-x-0 bottom-0 h-px origin-left bg-paper"
                style={{
                  transform: `scaleX(${active ? 1 : 0})`,
                  transition: active ? "transform 1600ms linear" : "none",
                }}
              />
            </li>
          );
        })}
      </ol>
      <p className="sr-only">
        An agent decides a trade, posts only a sealed commitment, the contract checks proofs of policy, funds and price,
        then both legs settle atomically and the public sees only a receipt.
      </p>
    </div>
  );
}
