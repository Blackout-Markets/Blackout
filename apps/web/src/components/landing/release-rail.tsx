"use client";

import { useEffect, useRef, useState } from "react";
import { MILESTONES } from "@/lib/capabilities";

/**
 * Release path as a rail that fills while you scroll. Each milestone is a
 * redaction bar that lifts when the rail reaches it, revealing its name; the
 * mainnet row stays blacked out until there is an audit to point at.
 */
const STATUS_TEXT: Record<string, string> = { live: "Done", next: "In build", planned: "Planned" };

export function ReleaseRail() {
  const ref = useRef<HTMLOListElement>(null);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let shown = 0;
    let last = performance.now();
    const target = () => {
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      // 0 when the list top hits 80% of the viewport, 1 when its bottom hits 55%
      return Math.max(0, Math.min(1, (vh * 0.8 - r.top) / (r.height + vh * 0.25)));
    };
    // Ease toward the scroll position every frame so the rail glides, not jumps.
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const goal = target();
      shown = reduce ? goal : shown + (goal - shown) * (1 - Math.exp(-6 * dt));
      if (Math.abs(goal - shown) < 0.0005) shown = goal;
      setProgress((p) => (Math.abs(p - shown) < 0.0005 ? p : shown));
      raf = requestAnimationFrame(tick);
    };
    const io = new IntersectionObserver(([e]) => {
      cancelAnimationFrame(raf);
      if (e.isIntersecting) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    });
    io.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
    };
  }, []);

  const rows = [
    ...MILESTONES.map((m) => ({ id: m.id, name: m.name, status: STATUS_TEXT[m.status], live: m.status === "live", sealed: false })),
    { id: "4663", name: "Mainnet, behind an external security review and a Safe admin", status: "After audit", live: false, sealed: true },
  ];
  const n = rows.length;

  return (
    <ol ref={ref} className="relative mt-14 border-t border-line-strong pl-10">
      {/* rail */}
      <span className="absolute bottom-0 left-[11px] top-0 w-px bg-line" aria-hidden />
      <span
        className="absolute left-[11px] top-0 w-px origin-top bg-paper"
        style={{ height: "100%", transform: `scaleY(${progress})` }}
        aria-hidden
      />
      {rows.map((r, i) => {
        const reached = progress >= (i + 0.5) / n;
        return (
          <li key={r.id} className="relative grid grid-cols-[52px_1fr_auto] items-baseline gap-3 border-b sm:grid-cols-[80px_1fr_auto] sm:gap-6 border-line py-5">
            <span
              aria-hidden
              className={
                "absolute left-[-34px] top-1/2 size-[9px] -translate-y-1/2 border transition-[background-color,border-color,transform] duration-500 " +
                (reached ? (r.live ? "border-celadon bg-celadon" : "border-paper bg-paper") : "border-line-strong bg-ink-950")
              }
            />
            <span className="font-mono text-[13px] text-fg-3">{r.id}</span>
            <span className="relative justify-self-start text-[15px] text-fg">
              {r.name}
              <span
                aria-hidden
                className="absolute inset-x-[-4px] inset-y-[2px] origin-right bg-paper"
                style={{
                  transform: `scaleX(${r.sealed || !reached ? 1 : 0})`,
                  transition: "transform 520ms cubic-bezier(.7,0,.2,1)",
                }}
              />
            </span>
            <span className={"label whitespace-nowrap " + (r.live ? "text-celadon" : "")}>{r.status}</span>
          </li>
        );
      })}
    </ol>
  );
}
