"use client";

import { useState } from "react";
import { BLACKOUT_TOKEN, BLACKOUT_TOKEN_URL } from "@/lib/social";

/** $BLACKOUT contract address with copy + explorer link. `compact` = one-line footer form. */
export function TokenCA({ compact = false, className = "" }: { compact?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(BLACKOUT_TOKEN);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked: the address stays selectable */
    }
  };
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 ${className}`}>
      <span className="label text-fg-3">{compact ? "CA" : "$BLACKOUT · CA · Robinhood Chain"}</span>
      <a
        href={BLACKOUT_TOKEN_URL}
        target="_blank"
        rel="noreferrer"
        title="View on Blockscout"
        className="min-w-0 font-mono text-xs text-celadon [overflow-wrap:anywhere] hover:underline"
      >
        {compact ? `${BLACKOUT_TOKEN.slice(0, 6)}…${BLACKOUT_TOKEN.slice(-4)}` : BLACKOUT_TOKEN}
      </a>
      <button
        type="button"
        onClick={copy}
        aria-label="Copy contract address"
        className="font-mono text-[11px] uppercase tracking-wider text-fg-2 hover:text-fg"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
