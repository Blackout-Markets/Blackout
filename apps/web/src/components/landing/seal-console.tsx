"use client";

import { useMemo, useState } from "react";
import { encodePacked, keccak256, toHex } from "viem";

/**
 * Interactive seal: drag size and price, the left card is what you see, the right card is
 * what the chain stores. The commitment is a real keccak256 of the packed terms + a salt
 * re-rolled on every "seal", computed in the browser (nothing is sent anywhere).
 */

const TICKERS = ["TSLA", "NVDA", "AMZN", "AAPL"] as const;

function Knob({ label, value, min, max, step, onChange, fmt }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt: (v: number) => string }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className="block">
      <div className="flex items-baseline justify-between">
        <span className="label">{label}</span>
        <span className="display tabular-nums text-[28px]">{fmt(value)}</span>
      </div>
      <div className="relative mt-3 h-8">
        <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-line-strong" />
        <div className="absolute left-0 top-1/2 h-[3px] -translate-y-1/2 bg-celadon" style={{ width: `${pct}%` }} />
        <div className="pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-celadon bg-ink-950 shadow-[0_0_24px_rgba(167,215,197,0.55)]" style={{ left: `${pct}%` }} />
        <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="absolute inset-0 w-full cursor-ew-resize opacity-0" aria-label={label} />
      </div>
    </label>
  );
}

export function SealConsole() {
  const [ticker, setTicker] = useState<(typeof TICKERS)[number]>("TSLA");
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [size, setSize] = useState(1200);
  const [price, setPrice] = useState(412.5);
  const [salt, setSalt] = useState(1);
  const [sealedAt, setSealedAt] = useState(0);

  const commit = useMemo(
    () =>
      keccak256(
        encodePacked(
          ["string", "string", "uint256", "uint256", "bytes32"],
          [ticker, side, BigInt(size), BigInt(Math.round(price * 100)), toHex(salt, { size: 32 })],
        ),
      ),
    [ticker, side, size, price, salt],
  );

  const seal = () => {
    setSalt((s) => (s * 48271 + 11) % 2147483647);
    setSealedAt((n) => n + 1);
  };

  return (
    <div className="grid overflow-hidden rounded-[18px] border border-line bg-line lg:grid-cols-[1fr_auto_1fr]" style={{ gap: 1 }}>
      {/* you */}
      <div className="bg-ink-925 p-8 xl:p-10">
        <div className="flex items-center justify-between">
          <span className="label">You see</span>
          <div className="flex gap-1">
            {TICKERS.map((t) => (
              <button key={t} onClick={() => setTicker(t)} className={`rounded-full px-3 py-1 font-mono text-[11px] ${t === ticker ? "bg-paper text-ink-950" : "text-fg-2 hover:text-fg"}`}>
                {t}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-8 flex gap-2">
          {(["BUY", "SELL"] as const).map((s) => (
            <button key={s} onClick={() => setSide(s)} className={`flex-1 rounded-md border py-2 font-mono text-[12px] ${s === side ? "border-celadon text-celadon" : "border-line text-fg-3 hover:text-fg-2"}`}>
              {s}
            </button>
          ))}
        </div>
        <div className="mt-8 space-y-8">
          <Knob label="Size" value={size} min={10} max={10000} step={10} onChange={setSize} fmt={(v) => v.toLocaleString("en-US")} />
          <Knob label="Price" value={price} min={100} max={900} step={0.5} onChange={setPrice} fmt={(v) => `$${v.toFixed(2)}`} />
        </div>
      </div>

      {/* seal button */}
      <div className="flex items-center justify-center bg-ink-950 p-6">
        <button onClick={seal} className="group relative grid h-28 w-28 place-items-center rounded-full border border-line-strong transition-transform active:scale-95" aria-label="Seal">
          <span key={sealedAt} className="absolute inset-0 rounded-full border border-celadon opacity-0 [animation:ping-once_900ms_ease-out]" />
          <span className="absolute inset-3 rounded-full bg-paper transition-colors group-hover:bg-white" />
          <span className="relative font-mono text-[12px] tracking-[0.2em] text-ink-950">SEAL →</span>
        </button>
      </div>

      {/* chain */}
      <div className="bg-ink-925 p-8 xl:p-10">
        <span className="label">Chain sees</span>
        <div className="mt-8 space-y-5">
          {[ticker.length * 22, 120, 150].map((w, i) => (
            <div key={`${i}-${sealedAt}`} className="h-7 origin-left rounded-sm bg-paper [animation:bar-in_500ms_cubic-bezier(.22,1,.36,1)_both]" style={{ width: w + 40, animationDelay: `${i * 70}ms` }} />
          ))}
        </div>
        <p className="label mt-10">Commitment</p>
        <p key={commit} className="mt-3 break-all font-mono text-[13px] leading-relaxed text-celadon [animation:fade-in_400ms_ease-out]">
          {commit}
        </p>
        <p className="mt-6 font-mono text-[11px] text-fg-3">keccak256 · computed in your browser</p>
      </div>
    </div>
  );
}
