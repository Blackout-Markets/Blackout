"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { XLink } from "./x-link";

/** Below lg the header nav collapses into this menu. Closes on route change, outside tap and Escape. */
export function MobileNav({ items, chainId }: { items: readonly (readonly [string, string])[]; chainId: number }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(pathname);

  if (seen !== pathname) {
    setSeen(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="lg:hidden">
      <button
        type="button"
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        aria-controls="mobile-nav"
        onClick={() => setOpen((o) => !o)}
        className="flex size-9 items-center justify-center rounded-[6px] border border-line text-fg-2 hover:text-fg"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5">
          {open ? <path d="M3 3l10 10M13 3L3 13" /> : <path d="M2 4h12M2 8h12M2 12h12" />}
        </svg>
      </button>
      {open && (
        <nav
          id="mobile-nav"
          className="absolute inset-x-3 top-[calc(100%+0.5rem)] z-50 rounded-[10px] border border-line-strong bg-ink-900 p-2 shadow-2xl shadow-black/60"
        >
          {items.map(([label, href]) => {
            const active = pathname === href || pathname.startsWith(href + "/");
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={
                  "flex h-11 items-center rounded-md px-3 text-[15px] " +
                  (active ? "bg-ink-850 text-fg" : "text-fg-2 hover:bg-ink-850 hover:text-fg")
                }
              >
                {label}
              </Link>
            );
          })}
          <p className="mt-1 flex items-center gap-2 border-t border-line px-3 pb-1 pt-3 font-mono text-[11px] text-fg-3">
            <span aria-hidden className="h-[6px] w-[6px] rounded-full bg-celadon" />
            Mainnet {chainId}
          </p>
          <XLink label className="h-11 px-3 text-[15px]" />
        </nav>
      )}
    </div>
  );
}
