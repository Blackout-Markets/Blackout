"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useAccount, useSwitchChain } from "wagmi";

const OPTS = [
  [46630, "Testnet 46630"],
  [4663, "Mainnet 4663"],
] as const;

const setChainCookie = (id: number) => {
  // a plain browser cookie read by server pages (lib/chain.ts); not a secret, not httpOnly
  document.cookie = `bk_chain=${id}; path=/; max-age=31536000; samesite=lax`;
};

/** Header network picker: stores the choice in the `bk_chain` cookie, re-renders server pages, and asks the wallet to follow. */
export function NetworkSwitch({ chainId, compact }: { chainId: number; compact?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const account = useAccount();
  const { switchChain } = useSwitchChain();
  const pick = (id: number) => {
    if (id === chainId) return;
    setChainCookie(id);
    if (account.status === "connected" && account.chainId !== id) switchChain({ chainId: id as 46630 | 4663 });
    start(() => router.refresh());
  };
  return (
    <div role="radiogroup" aria-label="Network" className={`items-center gap-1 rounded-[6px] border border-line p-[3px] font-mono text-[11px] ${compact ? "flex" : "hidden md:inline-flex"}`}>
      {OPTS.map(([id, label]) => (
        <button
          key={id}
          role="radio"
          aria-checked={id === chainId}
          disabled={pending}
          onClick={() => pick(id)}
          className={`flex items-center gap-2 rounded-[4px] px-2.5 py-[5px] ${id === chainId ? "bg-ink-850 text-fg" : "text-fg-3 hover:text-fg"}`}
        >
          <span aria-hidden className={`h-[6px] w-[6px] rounded-full ${id === 4663 ? "bg-celadon" : "bg-warn"}`} />
          {label}
        </button>
      ))}
    </div>
  );
}
