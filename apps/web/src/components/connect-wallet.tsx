"use client";

import { useEffect, useRef, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { TARGET_CHAIN } from "@/lib/wagmi";

function short(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/**
 * EIP-6963 wallet picker. Lists every announced provider; falls back to a clear
 * "no wallet detected" state. Wrong network gets an explicit switch action (brief §29 UI cases).
 */
export function ConnectWallet() {
  const { address, chainId, status } = useAccount();
  const { connectors, connect, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: switching } = useSwitchChain();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- hydration guard for wallet-only state
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  // EIP-6963 announces have a real id (rdns); the generic "injected" entry duplicates one of them.
  const wallets = connectors.filter((c) => c.id !== "injected" || connectors.length === 1);

  if (!mounted) {
    return <button className="h-9 rounded-md border border-line px-4 font-mono text-xs text-fg-3">CONNECT</button>;
  }

  if (status === "connected" && address) {
    const wrong = chainId !== TARGET_CHAIN.id;
    return (
      <div className="flex items-center gap-2">
        {wrong ? (
          <button
            onClick={() => switchChain({ chainId: TARGET_CHAIN.id })}
            disabled={switching}
            className="h-9 rounded-md border border-warn/40 bg-warn/10 px-3 font-mono text-xs text-warn"
          >
            {switching ? "SWITCHING…" : `WRONG NETWORK · SWITCH TO ${TARGET_CHAIN.id}`}
          </button>
        ) : (
          <span className="flex h-9 items-center gap-2 rounded-md border border-line bg-celadon-900/60 px-3 font-mono text-xs text-celadon">
            <span className="size-1.5 rounded-full bg-celadon" />
            {TARGET_CHAIN.id}
          </span>
        )}
        <button
          onClick={() => disconnect()}
          title="Disconnect"
          className="h-9 rounded-md border border-line px-3 font-mono text-xs text-fg hover:border-line-strong"
        >
          {short(address)}
        </button>
      </div>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="h-9 rounded-md bg-signal px-4 font-mono text-xs font-medium tracking-wide text-white hover:bg-signal-deep"
      >
        {isPending ? "CONNECTING…" : "CONNECT"}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-72 rounded-lg border border-line bg-ink-900 p-2 shadow-2xl shadow-black/60">
          <p className="px-2 pb-2 pt-1 font-mono text-[11px] uppercase tracking-wider text-fg-3">Detected wallets</p>
          {wallets.length === 0 && (
            <p className="px-2 py-3 text-sm text-fg-2">No browser wallet detected. Install an EIP-6963 wallet to continue.</p>
          )}
          {wallets.map((c) => (
            <button
              key={c.uid}
              onClick={() => {
                connect({ connector: c, chainId: TARGET_CHAIN.id });
                setOpen(false);
              }}
              className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-ink-850"
            >
              {c.icon ? (
                // eslint-disable-next-line @next/next/no-img-element -- data: URI icons from EIP-6963
                <img src={c.icon} alt="" className="size-5 rounded" />
              ) : (
                <span className="size-5 rounded bg-ink-800" />
              )}
              <span>{c.name}</span>
            </button>
          ))}
          {error && <p className="px-2 pt-2 text-xs text-danger">{error.message.split("\n")[0]}</p>}
        </div>
      )}
    </div>
  );
}
