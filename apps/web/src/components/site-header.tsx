import Link from "next/link";
import { ConnectWallet } from "./connect-wallet";

const NAV = [
  ["Markets", "/markets"],
  ["Trade", "/trade"],
  ["Vault", "/vault"],
  ["Agents", "/agents"],
  ["Proofs", "/proofs"],
  ["Developers", "/developers"],
  ["Status", "/status"],
] as const;

/** The mark: grooved ribbon with one half twist, celadon. Source: brand file BLACKOUTnoBG.png. */
export function Mark({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- tiny static brand asset, no optimisation needed
    <img src="/brand/blackout-mark-128.png" alt="" width={size} height={size} className={"shrink-0 " + className} />
  );
}

/** Wordmark: the mark plus spaced caps, set in the display face. */
export function Wordmark({ className = "", size = 24 }: { className?: string; size?: number }) {
  return (
    <span className={"inline-flex items-center gap-[0.6em] leading-none " + className}>
      <Mark size={size} />
      <span className="font-display font-medium tracking-[0.22em]">BLACKOUT</span>
    </span>
  );
}

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 px-3 pt-3 lg:px-4">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-10 rounded-[10px] border border-line-strong bg-ink-900 pl-4 pr-2 lg:pl-5">
        <Link href="/" aria-label="BLACKOUT home" className="text-[14px] text-fg">
          <Wordmark size={26} />
        </Link>
        <nav className="hidden items-center gap-7 text-[13px] text-fg-2 lg:flex">
          {NAV.map(([label, href]) => (
            <Link key={href} href={href} className="hover:text-fg">
              {label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden items-center gap-2 rounded-[6px] border border-line px-3 py-[7px] font-mono text-[11px] text-fg-2 md:inline-flex">
            <span aria-hidden className="h-[6px] w-[6px] rounded-full bg-warn" />
            Testnet 46630 · in build
          </span>
          <ConnectWallet />
        </div>
      </div>
    </header>
  );
}
