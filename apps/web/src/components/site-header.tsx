import Link from "next/link";
import { ConnectWallet } from "./connect-wallet";

const NAV = [
  ["Markets", "/markets"],
  ["Trade", "/trade"],
  ["Agreements", "/agreements"],
  ["Agents", "/agents"],
  ["Proofs", "/proofs"],
  ["Activity", "/activity"],
  ["Developers", "/developers"],
] as const;

export function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <span aria-hidden className="grid size-5 place-items-center rounded-[3px] border border-celadon/40 bg-ink-850">
        <span className="h-[3px] w-3 bg-celadon" />
      </span>
      <span className="font-mono text-sm font-semibold tracking-[0.28em] text-fg">BLACKOUT</span>
    </span>
  );
}

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-ink-950/85 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-8 px-6">
        <Link href="/" aria-label="BLACKOUT home">
          <Wordmark />
        </Link>
        <nav className="hidden items-center gap-5 text-[13px] text-fg-2 lg:flex">
          {NAV.map(([label, href]) => (
            <Link key={href} href={href} className="hover:text-fg">
              {label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto">
          <ConnectWallet />
        </div>
      </div>
    </header>
  );
}
