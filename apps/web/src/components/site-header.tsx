import Link from "next/link";
import { appChain } from "@/lib/chain";
import { ConnectWallet } from "./connect-wallet";
import { XLink } from "./x-link";
import { MobileNav } from "./mobile-nav";

const NAV = [
  ["Markets", "/markets"],
  ["Trade", "/trade"],
  ["Vault", "/vault"],
  ["Agents", "/agents"],
  ["Proofs", "/proofs"],
  ["Developers", "/developers"],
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

export async function SiteHeader({ minimal = false }: { minimal?: boolean } = {}) {
  const chain = await appChain();
  return (
    <header className={minimal ? "absolute inset-x-0 top-0 z-40 px-3 pt-3 lg:px-4" : "sticky top-0 z-40 px-3 pt-3 lg:px-4"}>
      <div className="relative mx-auto max-w-[1440px]">
        <div className={"flex h-14 items-center gap-4 rounded-[10px] pl-4 pr-2 lg:gap-10 lg:pl-5 " + (minimal ? "" : "border border-line-strong bg-ink-900")}>
          <Link href="/" aria-label="BLACKOUT home" className="text-[14px] text-fg">
            <Wordmark size={26} className="max-[380px]:[&>span:last-child]:hidden" />
          </Link>
          {!minimal && (
          <nav className="hidden items-center gap-7 text-[13px] text-fg-2 lg:flex">
            {NAV.map(([label, href]) => (
              <Link key={href} href={href} className="hover:text-fg">
                {label}
              </Link>
            ))}
          </nav>
          )}
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden items-center gap-2 rounded-[6px] border border-line px-3 py-[7px] font-mono text-[11px] text-fg-2 md:inline-flex">
              <span aria-hidden className="h-[6px] w-[6px] rounded-full bg-celadon" />
              Mainnet {chain}
            </span>
            <XLink className="hidden h-9 w-9 justify-center rounded-[6px] border border-line md:inline-flex" />
            <ConnectWallet target={chain} />
            <MobileNav items={NAV} chainId={chain} />
          </div>
        </div>
      </div>
    </header>
  );
}
