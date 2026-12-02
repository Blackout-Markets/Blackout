"use client";

import { explorerTxUrl } from "@blackout/chains";
import { useCallback, useEffect, useRef, useState } from "react";

type Item = {
  tx: string;
  block: number;
  ts: number;
  source: "live" | "proof";
  kind: "executed" | "granted" | "revoked" | "shielded" | "blocked" | "ok";
  label: string;
  actor?: string;
};
type Feed = { head: number; headTs: number; live: Item[]; history: Item[] };

const POLL_MS = 6_000;

function ago(sec: number) {
  const d = Math.max(0, sec);
  if (d < 60) return `${d}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

function Row({ it, chainId, now, fresh }: { it: Item; chainId: number; now: number; fresh?: boolean }) {
  const bad = it.kind === "blocked";
  return (
    <li
      className={`grid grid-cols-[86px_1fr_170px] items-center gap-4 border-b border-line py-2.5 text-[13px] transition-colors duration-1000 ${
        fresh ? "bg-celadon/10" : ""
      }`}
    >
      <span className="font-mono text-[11px] text-fg-3">{ago(now - it.ts)}</span>
      <span className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${bad ? "bg-danger" : it.kind === "shielded" ? "bg-celadon" : "bg-fg-2"}`}
        />
        <span className={`truncate ${bad ? "text-fg" : "text-fg-2"}`}>
          {bad ? <span className="mr-1.5 font-mono text-[11px] text-danger">BLOCKED</span> : null}
          {it.label}
        </span>
      </span>
      <a
        href={explorerTxUrl(chainId, it.tx)}
        target="_blank"
        rel="noreferrer"
        className="text-right font-mono text-[11px] text-fg-3 hover:text-fg"
      >
        {short(it.tx)} ↗
      </a>
    </li>
  );
}

/**
 * Live agent activity read from chain via /api/agents/feed (polled), and a step-by-step replay of the
 * recorded mainnet proof runs. Every row links to its transaction; nothing is simulated.
 */
export function AgentLive({ chainId }: { chainId: number }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [err, setErr] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(-1); // replay cursor; -1 = idle
  const known = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/agents/feed?chainId=${chainId}`, { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      const f = (await r.json()) as Feed;
      const keys = f.live.map((i) => i.tx + i.label);
      if (known.current) setFresh(new Set(keys.filter((k) => !known.current!.has(k))));
      known.current = new Set(keys);
      setFeed(f);
      setErr(false);
    } catch {
      setErr(true);
    }
  }, [chainId]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const p = setInterval(load, POLL_MS);
    const c = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(p);
      clearInterval(c);
    };
  }, [load]);

  const steps = feed ? [...feed.history].sort((a, b) => a.block - b.block) : [];
  useEffect(() => {
    if (shown < 0 || shown >= steps.length) return;
    const t = setTimeout(() => setShown((n) => n + 1), 550);
    return () => clearTimeout(t);
  }, [shown, steps.length]);

  const last = feed ? [...feed.live, ...feed.history].sort((a, b) => b.ts - a.ts)[0] : undefined;
  const blocked = steps.filter((s) => s.kind === "blocked").length;
  const replaying = shown >= 0;

  return (
    <section className="mt-16 border-t border-line pt-10" id="live">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label flex items-center gap-2">
            <span className={`h-1.5 w-1.5 rounded-full ${err ? "bg-danger" : "pulse-signal bg-celadon"}`} />
            {err ? "RPC unreachable · retrying" : feed ? `Live · block #${feed.head.toLocaleString("en-US")}` : "Connecting to chain…"}
          </p>
          <h2 className="display mt-3 text-3xl">Agents, running on chain.</h2>
        </div>
        {feed ? (
          <p className="font-mono text-[11px] text-fg-3">
            head {ago(now - feed.headTs)} · polled every {POLL_MS / 1000}s
          </p>
        ) : null}
      </div>

      <div className="mt-8 grid gap-10 lg:grid-cols-2">
        <div>
          <p className="label mb-3">Live activity · any AgentAccount + ShieldedVault</p>
          <ul className="min-h-[220px] border-t border-line">
            {feed?.live.length ? (
              feed.live.map((it) => <Row key={it.tx + it.label} it={it} chainId={chainId} now={now} fresh={fresh.has(it.tx + it.label)} />)
            ) : (
              <li className="py-6 text-[13px] leading-relaxed text-fg-3">
                {feed
                  ? `No agent transactions since this page started watching. Last on-chain agent activity: ${
                      last ? ago(now - last.ts) : "none recorded"
                    }. New rows appear here as blocks arrive.`
                  : "Reading the latest blocks…"}
              </li>
            )}
          </ul>
        </div>

        <div>
          <div className="mb-3 flex items-center justify-between">
            <p className="label">
              Mainnet proof run · {steps.length} txs · {blocked} refused
            </p>
            <button
              type="button"
              disabled={!steps.length || (replaying && shown < steps.length)}
              onClick={() => setShown(0)}
              className="btn-ghost h-8 px-3 text-[11px] disabled:opacity-40"
            >
              {replaying && shown < steps.length ? `Replaying ${shown}/${steps.length}` : replaying ? "↻ Replay" : "▶ Run proof"}
            </button>
          </div>
          <ul className="min-h-[220px] border-t border-line">
            {(replaying ? steps.slice(0, shown) : steps.slice(-6).reverse()).map((it, i, arr) => (
              <Row key={it.tx + it.label} it={it} chainId={chainId} now={now} fresh={replaying && i === arr.length - 1} />
            ))}
          </ul>
          {replaying && shown >= steps.length ? (
            <p className="mt-3 font-mono text-[11px] text-celadon">
              ✓ {steps.length - blocked} allowed · {blocked} refused by the contract or the proof · all on mainnet
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
