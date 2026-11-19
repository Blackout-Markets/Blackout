"use client";

import { useState } from "react";

/**
 * Official issuer logo from Robinhood's registry CDN (cdn.robinhood.com). The ticker monogram is always
 * rendered underneath and the logo fades in only once it has actually loaded, so an unreachable CDN
 * (geo-blocked in some regions) degrades to the monogram instead of a blank or broken image.
 */
export function TokenLogo({ src, symbol, size = 40 }: { src?: string; symbol: string; size?: number }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  return (
    <span
      style={{ width: size, height: size }}
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-line-strong bg-ink-850 font-mono text-[10px] font-semibold text-fg-2"
      data-logo={src ? state : "none"}
    >
      {state !== "ok" && symbol.slice(0, 4)}
      {src && state !== "failed" && (
        // eslint-disable-next-line @next/next/no-img-element -- remote registry logo; next/image would proxy a third-party asset
        <img
          src={src}
          alt={`${symbol} logo`}
          width={size}
          height={size}
          loading="lazy"
          ref={(el) => {
            // Image may finish loading before hydration attaches onLoad.
            if (el?.complete && el.naturalWidth > 0) setState("ok");
          }}
          onLoad={() => setState("ok")}
          onError={() => setState("failed")}
          className={`absolute inset-0 h-full w-full bg-paper object-contain transition-opacity duration-300 ${state === "ok" ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </span>
  );
}
