"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Candle } from "@/lib/server/quotes";

const PAD = { l: 4, r: 60, t: 12, b: 26 };

/** Chart is drawn at its real pixel width so axis text stays 11px on phones instead of shrinking with a fixed viewBox. */
function useWidth<T extends Element>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function fmtTime(t: number, intraday: boolean) {
  const d = new Date(t * 1000);
  return intraday
    ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/New_York" })
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
}

export function PriceChart({ candles, currency, intraday }: { candles: Candle[]; currency: string; intraday: boolean }) {
  const [mode, setMode] = useState<"candle" | "line">("candle");
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [boxRef, W] = useWidth<HTMLDivElement>(960);
  const H = W < 640 ? Math.round(W * 0.78) : 420;
  const VOL_H = W < 640 ? 44 : 64;

  const g = useMemo(() => {
    const lo = Math.min(...candles.map((c) => c.l));
    const hi = Math.max(...candles.map((c) => c.h));
    const pad = (hi - lo) * 0.06 || hi * 0.01 || 1;
    const min = lo - pad;
    const max = hi + pad;
    const vmax = Math.max(...candles.map((c) => c.v), 1);
    const plotW = W - PAD.l - PAD.r;
    const priceH = H - PAD.t - PAD.b - VOL_H;
    const step = plotW / candles.length;
    const x = (i: number) => PAD.l + step * (i + 0.5);
    const y = (p: number) => PAD.t + ((max - p) / (max - min)) * priceH;
    const vy = (v: number) => H - PAD.b - (v / vmax) * (VOL_H - 8);
    const ticks = Array.from({ length: 5 }, (_, i) => min + ((max - min) * (i + 0.5)) / 5);
    return { step, x, y, vy, ticks, priceH };
  }, [candles, W, H, VOL_H]);

  const fmt = (p: number) => p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: p < 1 ? 4 : 2 });
  const first = candles[0];
  const last = candles.at(-1);
  if (!first || !last) return null;
  const up = last.c >= first.o;
  const tone = up ? "var(--color-celadon)" : "var(--color-danger)";
  const line = candles.map((c, i) => `${i ? "L" : "M"}${g.x(i).toFixed(1)},${g.y(c.c).toFixed(1)}`).join("");
  const h = hover !== null ? candles[hover] : undefined;
  const bodyW = Math.max(1, Math.min(14, g.step * 0.64));
  const labelEvery = Math.max(1, Math.ceil(candles.length / Math.max(3, Math.floor(W / 120))));

  function onMove(e: React.PointerEvent<SVGSVGElement>) {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r) return;
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round((px - PAD.l) / g.step - 0.5);
    setHover(Math.max(0, Math.min(candles.length - 1, i)));
  }

  const shown = h ?? last;
  return (
    <div ref={boxRef}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="grid grid-cols-3 gap-x-4 gap-y-1 font-mono text-[11px] text-fg-3 sm:flex sm:flex-wrap sm:gap-x-5" data-testid="ohlc">
          <span className="col-span-3 text-fg-2 sm:col-auto sm:text-fg-3">{fmtTime(shown.t, intraday)}</span>
          <span>O <b className="font-normal text-fg-2">{fmt(shown.o)}</b></span>
          <span>H <b className="font-normal text-fg-2">{fmt(shown.h)}</b></span>
          <span>L <b className="font-normal text-fg-2">{fmt(shown.l)}</b></span>
          <span>C <b className="font-normal text-fg">{fmt(shown.c)}</b></span>
          <span>Vol <b className="font-normal text-fg-2">{shown.v.toLocaleString("en-US")}</b></span>
        </div>
        <div className="flex rounded-md border border-line p-0.5 font-mono text-[11px]">
          {(["candle", "line"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              aria-pressed={mode === m}
              className={`rounded px-3 py-1 uppercase max-sm:min-h-8 ${mode === m ? "bg-ink-800 text-fg" : "text-fg-3 hover:text-fg-2"}`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none select-none"
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`${mode} chart, ${candles.length} bars`}
      >
        {g.ticks.map((p) => (
          <g key={p}>
            <line x1={PAD.l} x2={W - PAD.r} y1={g.y(p)} y2={g.y(p)} stroke="var(--color-line)" />
            <text x={W - PAD.r + 8} y={g.y(p) + 4} fontSize={11} fill="var(--color-fg-3)" fontFamily="var(--font-mono, monospace)">
              {fmt(p)}
            </text>
          </g>
        ))}
        {candles.map((c, i) =>
          i % labelEvery === 0 ? (
            <text key={c.t} x={Math.max(PAD.l, g.x(i))} y={H - 8} fontSize={10.5} textAnchor={g.x(i) < 28 ? "start" : "middle"} fill="var(--color-fg-3)" fontFamily="var(--font-mono, monospace)">
              {fmtTime(c.t, intraday).replace(/, \d{4}$/, "")}
            </text>
          ) : null,
        )}
        {candles.map((c, i) => (
          <rect
            key={`v${c.t}`}
            x={g.x(i) - bodyW / 2}
            y={g.vy(c.v)}
            width={bodyW}
            height={H - PAD.b - g.vy(c.v)}
            fill={c.c >= c.o ? "var(--color-celadon)" : "var(--color-danger)"}
            opacity={hover === i ? 0.5 : 0.18}
          />
        ))}
        {mode === "line" ? (
          <>
            <path d={`${line}L${g.x(candles.length - 1)},${PAD.t + g.priceH}L${g.x(0)},${PAD.t + g.priceH}Z`} fill={tone} opacity={0.07} />
            <path d={line} fill="none" stroke={tone} strokeWidth={1.8} strokeLinejoin="round" />
          </>
        ) : (
          candles.map((c, i) => {
            const col = c.c >= c.o ? "var(--color-celadon)" : "var(--color-danger)";
            const top = g.y(Math.max(c.o, c.c));
            return (
              <g key={`c${c.t}`}>
                <line x1={g.x(i)} x2={g.x(i)} y1={g.y(c.h)} y2={g.y(c.l)} stroke={col} strokeWidth={1} />
                <rect x={g.x(i) - bodyW / 2} y={top} width={bodyW} height={Math.max(1, g.y(Math.min(c.o, c.c)) - top)} fill={col} />
              </g>
            );
          })
        )}
        <line x1={PAD.l} x2={W - PAD.r} y1={g.y(last.c)} y2={g.y(last.c)} stroke={tone} strokeDasharray="3 4" opacity={0.6} />
        <rect x={W - PAD.r + 2} y={g.y(last.c) - 10} width={PAD.r - 4} height={20} rx={3} fill={tone} />
        <text x={W - PAD.r + 8} y={g.y(last.c) + 4} fontSize={11} fill="var(--color-ink-950)" fontFamily="var(--font-mono, monospace)">
          {fmt(last.c)}
        </text>
        {h && hover !== null && (
          <g pointerEvents="none">
            <line x1={g.x(hover)} x2={g.x(hover)} y1={PAD.t} y2={H - PAD.b} stroke="var(--color-line-strong)" />
            <line x1={PAD.l} x2={W - PAD.r} y1={g.y(h.c)} y2={g.y(h.c)} stroke="var(--color-line-strong)" />
            <circle cx={g.x(hover)} cy={g.y(h.c)} r={3.5} fill="var(--color-fg)" />
          </g>
        )}
      </svg>
      <p className="mt-2 font-mono text-[10.5px] text-fg-3">Prices in {currency}. Times in New York (exchange time).</p>
    </div>
  );
}
