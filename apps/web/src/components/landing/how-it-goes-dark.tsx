"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Sticky scrollytelling. Left: three steps. Right: one protocol diagram that
 * lights up per step. A diagram of the mechanism, not product data.
 */
const STEPS = [
  {
    title: "The intent goes dark",
    body: "The agent commits its size, limit and counterparty rules as a hash. Only the commitment reaches the chain. The terms stay with the agent and whoever it asks for a quote.",
  },
  {
    title: "Proof instead of disclosure",
    body: "Before anything moves, the settlement contract asks for proofs: the agent's policy allows this trade, the funds exist, the price sits inside the band. It checks the claims without reading the numbers.",
  },
  {
    title: "Atomic, then silent",
    body: "Both legs settle in one transaction on Robinhood Chain, or neither does. What stays public is a proof receipt. Enough for an auditor, useless to a front-runner.",
  },
] as const;

const MONO = "var(--font-mono)";
const PAPER = "#ecebe5";
const DIM = "#6c6c67";
const CEL = "#a7d7c5";

function Visual({ step }: { step: number }) {
  const op = (n: number) => ({ opacity: step >= n ? 1 : 0.12, transition: "opacity .5s" });
  const bar = (x: number, y: number, w: number) => <rect x={x} y={y} width={w} height="10" fill={PAPER} />;
  return (
    <svg viewBox="0 0 480 480" className="h-full max-h-[520px] w-full" fill="none" aria-hidden>
      {/* chain baseline */}
      <path d="M20 440 H460" stroke={PAPER} strokeOpacity=".12" />
      <text x="20" y="466" fill={DIM} fontSize="10" fontFamily={MONO} letterSpacing="1.4">ROBINHOOD CHAIN · PUBLIC STATE</text>

      {/* 1: intent -> commitment */}
      <g style={op(0)}>
        <rect x="30" y="40" width="160" height="110" stroke={PAPER} strokeOpacity=".4" fill="#0c0d10" />
        <text x="44" y="64" fill={DIM} fontSize="10" fontFamily={MONO} letterSpacing="1.4">INTENT · PRIVATE</text>
        <text x="44" y="88" fill={DIM} fontSize="10" fontFamily={MONO}>size</text>
        {bar(96, 79, 78)}
        <text x="44" y="110" fill={DIM} fontSize="10" fontFamily={MONO}>limit</text>
        {bar(96, 101, 56)}
        <text x="44" y="132" fill={DIM} fontSize="10" fontFamily={MONO}>with</text>
        {bar(96, 123, 70)}
        <path d="M190 95 H290" stroke={PAPER} strokeOpacity=".5" />
        <rect x="290" y="78" width="150" height="34" stroke={PAPER} strokeOpacity=".5" />
        <text x="365" y="100" textAnchor="middle" fill={PAPER} fontSize="11" fontFamily={MONO}>commit(h)</text>
        <path d="M365 112 V440" stroke={PAPER} strokeOpacity=".2" strokeDasharray="2 5" />
      </g>

      {/* 2: proof gate */}
      <g style={op(1)}>
        <path d="M110 150 V215" stroke={PAPER} strokeOpacity=".5" />
        <rect x="40" y="215" width="400" height="58" stroke={step === 1 ? PAPER : DIM} strokeOpacity=".9" fill="#0c0d10" />
        <text x="58" y="240" fill={PAPER} fontSize="11" fontFamily={MONO} letterSpacing="1.4">PROOF GATE</text>
        <text x="58" y="258" fill={DIM} fontSize="10" fontFamily={MONO}>policy ok · funds ok · price in band</text>
        <rect x="372" y="232" width="52" height="24" stroke={CEL} strokeOpacity={step >= 1 ? 0.9 : 0.2} />
        <text x="398" y="248" textAnchor="middle" fill={CEL} fontSize="10" fontFamily={MONO}>valid</text>
      </g>

      {/* 3: atomic settlement + receipt */}
      <g style={op(2)}>
        <path d="M240 273 V310" stroke={PAPER} strokeOpacity=".5" />
        <rect x="80" y="310" width="140" height="44" stroke={PAPER} strokeOpacity=".4" fill="#0c0d10" />
        <text x="150" y="337" textAnchor="middle" fill={PAPER} fontSize="11" fontFamily={MONO}>token leg</text>
        <rect x="260" y="310" width="140" height="44" stroke={PAPER} strokeOpacity=".4" fill="#0c0d10" />
        <text x="330" y="337" textAnchor="middle" fill={PAPER} fontSize="11" fontFamily={MONO}>USDG leg</text>
        <path d="M220 332 H260" stroke={PAPER} strokeOpacity=".6" />
        <path d="M240 354 V376" stroke={CEL} strokeOpacity=".8" />
        <rect x="196" y="376" width="88" height="32" fill="#0c0d10" stroke={CEL} />
        <text x="240" y="396" textAnchor="middle" fill={CEL} fontSize="10" fontFamily={MONO} letterSpacing="1.4">RECEIPT</text>
      </g>
    </svg>
  );
}

export function HowItGoesDark() {
  const [step, setStep] = useState(0);
  const refs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setStep(Number((e.target as HTMLElement).dataset.step));
        }
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    refs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className="grid border-y border-line lg:grid-cols-[1fr_1.15fr]">
      <div className="lg:border-r lg:border-line">
        {STEPS.map((s, n) => (
          <article
            key={s.title}
            data-step={n}
            ref={(el) => {
              refs.current[n] = el;
            }}
            className="flex min-h-[72vh] flex-col justify-center border-b border-line py-16 pr-10 last:border-b-0"
          >
            <span className="label">
              {String(n + 1).padStart(2, "0")} / 03
            </span>
            <h3 className={"display mt-5 text-[clamp(2.2rem,3.6vw,3.4rem)] " + (step === n ? "text-fg" : "text-fg-3")}>
              {s.title}
            </h3>
            <p className="mt-5 max-w-[30rem] text-[15px] leading-relaxed text-fg-2">{s.body}</p>
          </article>
        ))}
      </div>
      <div className="relative hidden lg:block">
        <div className="sticky top-16 flex h-[calc(100vh-4rem)] items-center justify-center px-12">
          <Visual step={step} />
        </div>
      </div>
    </div>
  );
}
