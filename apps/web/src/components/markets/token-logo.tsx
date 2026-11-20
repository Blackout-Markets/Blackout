"use client";

import { useState } from "react";

/**
 * Company logo served same-origin via /api/logo/<token> (resolved server-side, see that route). The ticker
 * monogram is always rendered underneath and the logo fades in only once it has actually loaded, so a
 * missing logo degrades to the monogram instead of a blank or broken image.
 *
 * Logos come in both inks: dark marks on transparent need a light tile, white wordmarks on transparent
 * need a dark one. The image is same-origin, so on load we sample its opaque pixels and pick the tile.
 */
function tileFor(img: HTMLImageElement): Tile {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 24;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (!g) return "light";
    g.drawImage(img, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data;
    let n = 0;
    let lum = 0;
    let opaque = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 40) continue;
      opaque++;
      lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      n++;
    }
    // Fully opaque artwork brings its own background: fill the circle, no tile.
    if (opaque > 0.97 * 576) return "full";
    if (n === 0) return "light";
    return lum / n > 200 ? "dark" : "light";
  } catch {
    return "light";
  }
}

type Tile = "full" | "light" | "dark";

export function TokenLogo({ src, symbol, size = 40 }: { src?: string; symbol: string; size?: number }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const [tile, setTile] = useState<Tile>("light");
  const loaded = (el: HTMLImageElement) => {
    setTile(tileFor(el));
    setState("ok");
  };
  return (
    <span
      style={{ width: size, height: size }}
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-line-strong bg-ink-850 font-mono text-[10px] font-semibold text-fg-2"
      data-logo={src ? state : "none"}
      data-tile={state === "ok" ? tile : undefined}
    >
      {state !== "ok" && symbol.slice(0, 4)}
      {src && state !== "failed" && (
        // eslint-disable-next-line @next/next/no-img-element -- already proxied and cached by /api/logo
        <img
          src={src}
          alt={`${symbol} logo`}
          width={size}
          height={size}
          loading="lazy"
          ref={(el) => {
            // Image may finish loading before hydration attaches onLoad.
            if (el?.complete && el.naturalWidth > 0 && state === "loading") loaded(el);
          }}
          onLoad={(e) => loaded(e.currentTarget)}
          onError={() => setState("failed")}
          className={`absolute inset-0 h-full w-full transition-opacity duration-300 ${tile === "full" ? "object-cover" : tile === "dark" ? "bg-ink-800 object-contain p-[14%]" : "bg-paper object-contain p-[14%]"} ${state === "ok" ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </span>
  );
}
