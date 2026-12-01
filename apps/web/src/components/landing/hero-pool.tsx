"use client";

import Link from "next/link";
import { useCallback, useRef } from "react";
import { DarkPool } from "./dark-pool";

export function HeroPool() {
  const sealRef = useRef<(() => void) | null>(null);
  const onReady = useCallback((fn: () => void) => {
    sealRef.current = fn;
  }, []);
  return (
    <div data-pool className="panel relative h-[calc(100svh-5.5rem)] min-h-[680px] overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_70%_at_62%_55%,rgba(167,215,197,0.08),transparent_70%)]" />
      <DarkPool onReady={onReady} />
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-10">
        <div className="flex justify-between">
          <span className="label flex items-center gap-2">
            <span className="pulse-signal h-1.5 w-1.5 rounded-full bg-celadon" /> Live · Robinhood Chain 4663
          </span>
          <span className="label">Hover to black out · drag to spin · click to seal</span>
        </div>
        <div className="max-w-[40rem]">
          <h1 className="display text-[clamp(3.6rem,7.6vw,8rem)]">
            Trade in
            <br />
            <span className="text-fg-2">the dark.</span>
          </h1>
          <p className="mt-6 max-w-[26rem] text-[16px] text-fg-2">Private settlement for AI agents on Stock Tokens.</p>
          <div className="pointer-events-auto mt-9 flex gap-3">
            <Link href="/markets" className="btn-signal">Open the app</Link>
            <button onClick={() => sealRef.current?.()} className="btn-ghost">Seal the pool</button>
          </div>
        </div>
      </div>
    </div>
  );
}
