"use client";

import { useEffect, useRef } from "react";
import { prefersReducedMotion, useVisible } from "./use-in-view";

/**
 * Policy-bound execution, drawn. Orders leave the agent and meet the session
 * policy the owner signed. Orders inside it pass and settle; the rest stop at
 * the gate with the reason the contract would give. Illustration of the rule,
 * not live data.
 */
type Order = { sym: string; qty: number; why?: string };
const QUEUE: Order[] = [
  { sym: "NVDA", qty: 40 },
  { sym: "TSLA", qty: 10, why: "market not in policy" },
  { sym: "AAPL", qty: 25 },
  { sym: "NVDA", qty: 120, why: "size above cap (50)" },
  { sym: "SPY", qty: 15 },
  { sym: "AAPL", qty: 30 },
  { sym: "NVDA", qty: 20, why: "session expired" },
];

const PAPER = "#ecebe5";
const FG2 = "#a4a49d";
const FG3 = "#6c6c67";
const CEL = "#a7d7c5";
const LINE = "rgba(236,235,229,0.12)";
const BG = "#0c0d10";

type Live = { o: Order; born: number; lane: number };

export function PolicyGate() {
  const [wrapRef, visible] = useVisible<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !visible) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const mono = getComputedStyle(canvas).fontFamily;
    const slow = prefersReducedMotion();
    const SPEED = slow ? 0.35 : 1; // fraction of normal pace
    const TRAVEL = 4200 / SPEED; // ms for one order's life
    const EVERY = 1250 / SPEED;

    let w = 0;
    let h = 0;
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width;
      h = r.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const live: Live[] = [];
    let next = 0;
    let idx = 0;
    let raf = 0;
    const t0 = performance.now();

    const ease = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);

    const frame = (now: number) => {
      const t = now - t0;
      if (t >= next) {
        live.push({ o: QUEUE[idx % QUEUE.length], born: t, lane: idx % 3 });
        idx++;
        next = t + EVERY;
      }
      while (live.length && t - live[0].born > TRAVEL) live.shift();

      ctx.clearRect(0, 0, w, h);
      const gx = w * 0.56; // gate x
      const left = 28;
      const right = w - 28;
      const lanes = [h * 0.36, h * 0.52, h * 0.68];

      // rails
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 1;
      for (const y of lanes) {
        ctx.beginPath();
        ctx.moveTo(left + 70, y);
        ctx.lineTo(right - 90, y);
        ctx.stroke();
      }

      // agent + settlement labels
      ctx.font = `11px ${mono}`;
      ctx.fillStyle = FG3;
      ctx.textBaseline = "middle";
      ctx.fillText("AGENT", left, lanes[1]);
      ctx.textAlign = "right";
      ctx.fillText("SETTLED", right, lanes[1]);
      ctx.textAlign = "left";

      // the gate: the signed session policy
      const gy0 = h * 0.2;
      const gy1 = h * 0.84;
      ctx.fillStyle = BG;
      ctx.fillRect(gx - 7, gy0, 14, gy1 - gy0);
      ctx.strokeStyle = PAPER;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(gx - 7, gy0);
      ctx.lineTo(gx - 7, gy1);
      ctx.moveTo(gx + 7, gy0);
      ctx.lineTo(gx + 7, gy1);
      ctx.stroke();
      ctx.fillStyle = FG2;
      ctx.font = `11px ${mono}`;
      ctx.textAlign = "center";
      ctx.fillText("SESSION POLICY", gx, gy0 - 34);
      ctx.fillStyle = FG3;
      ctx.fillText("NVDA AAPL SPY · cap 50 · 1 session", gx, gy0 - 16);
      ctx.textAlign = "left";

      // orders
      for (const L of live) {
        const p = (t - L.born) / TRAVEL; // 0..1
        const y = lanes[L.lane];
        const startX = left + 80;
        const label = `${L.o.sym} ${L.o.qty}`;
        ctx.font = `12px ${mono}`;
        const tw = ctx.measureText(label).width + 16;
        const stopX = gx - 10 - tw;
        const endX = right - 96 - tw;
        let x: number;
        let alpha = 1;
        let passed = false;
        if (!L.o.why) {
          x = startX + (endX - startX) * ease(Math.min(1, p / 0.8));
          passed = x + tw > gx;
          if (p > 0.85) alpha = 1 - (p - 0.85) / 0.15;
        } else {
          x = startX + (stopX - startX) * ease(Math.min(1, p / 0.42));
          if (p > 0.8) alpha = 1 - (p - 0.8) / 0.2;
        }
        ctx.globalAlpha = Math.max(0, alpha);

        const blocked = L.o.why && p > 0.42;
        // chip
        ctx.fillStyle = passed ? CEL : blocked ? "#202228" : PAPER;
        ctx.fillRect(x, y - 12, tw, 24);
        ctx.fillStyle = passed || !blocked ? "#08090b" : FG3;
        ctx.fillText(label, x + 8, y + 1);

        if (blocked) {
          // strike + the contract's reason
          ctx.strokeStyle = PAPER;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x + 6, y);
          ctx.lineTo(x + tw - 6, y);
          ctx.stroke();
          ctx.fillStyle = PAPER;
          ctx.font = `11px ${mono}`;
          ctx.fillText(`reverted: ${L.o.why}`, gx + 18, y + 1);
        }
        if (passed && p < 0.82) {
          ctx.fillStyle = CEL;
          ctx.font = `11px ${mono}`;
          ctx.fillText("within policy", gx + 18, y - 22 < gy0 ? y + 24 : y - 22);
        }
        ctx.globalAlpha = 1;
      }

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [visible]);

  return (
    <div ref={wrapRef} className="relative overflow-hidden rounded-[14px] border border-line bg-ink-925">
      <canvas ref={canvasRef} className="block h-[380px] w-full font-mono" aria-hidden />
      <p className="sr-only">
        Orders from the agent meet the session policy. Orders for allowed markets under the size cap pass and settle. An
        order for a market outside the policy, one above the cap, and one after the session expired are reverted.
      </p>
      <p className="absolute bottom-4 left-6 font-mono text-[11px] text-fg-3">Illustration. Ships in M5.</p>
    </div>
  );
}
