import Link from "next/link";
import { Wordmark } from "./site-header";
import { TokenCA } from "./token-ca";
import { XLink } from "./x-link";

export function SiteFooter() {
  return (
    <footer className="overflow-hidden border-t border-line">
      <div className="mx-auto max-w-[1440px] px-6 lg:px-10">
        <div className="flex flex-wrap items-center justify-between gap-6 py-10 text-[13px] text-fg-2">
          <div className="flex flex-wrap items-center gap-x-7 gap-y-4">
            <Wordmark className="mr-4 w-full text-[13px] text-fg sm:w-auto" size={22} />
            <Link href="/markets" className="hover:text-fg">Markets</Link>
            <Link href="/developers" className="hover:text-fg">Developers</Link>
            <Link href="/proofs" className="hover:text-fg">Proofs</Link>
          </div>
          <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
            <TokenCA compact />
            <XLink label />
          </div>
        </div>
      </div>
    </footer>
  );
}
