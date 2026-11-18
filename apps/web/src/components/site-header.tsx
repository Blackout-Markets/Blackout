import Link from "next/link";
import { ConnectWallet } from "./connect-wallet";

const NAV = [
  ["Markets", "/markets"],
  ["Trade", "/trade"],
  ["Agents", "/agents"],
  ["Proofs", "/proofs"],
  ["Developers", "/developers"],
  ["Status", "/status"],
] as const;

/** Wordmark: serif caps, a redaction bar struck through OUT. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={"inline-flex items-baseline gap-[0.06em] font-display leading-none tracking-[0.04em] " + className}>
      BLACK
      <span className="relative">
        OUT
        <span aria-hidden className="absolute left-[2%] right-[-4%] top-[0.06em] bottom-[-0.02em] bg-paper" />
      </span>
    </span>
  );
}

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-ink-950">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-12 px-6 lg:px-10">
        <Link href="/" aria-label="BLACKOUT home" className="text-[22px]">
          <Wordmark />
        </Link>
        <nav className="hidden items-center gap-7 text-[13px] text-fg-2 lg:flex">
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
