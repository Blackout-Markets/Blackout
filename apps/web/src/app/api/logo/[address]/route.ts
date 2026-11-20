import { MARKETS } from "@/lib/markets";

export const runtime = "nodejs";

/**
 * GET /api/logo/:tokenAddress
 * Same-origin proxy for the official issuer logo listed in Robinhood's registry (cdn.robinhood.com).
 * The browser no longer needs to reach that CDN itself (unreachable from some networks), and only
 * registry logoUrls are fetched, keyed by token address, so this is not an open proxy.
 * 404 when the token has no logo or the CDN cannot be reached; the UI then shows the ticker monogram.
 */
const LOGOS = new Map(
  MARKETS.filter((m) => m.logoUrl).map((m) => [m.tokenAddress.toLowerCase(), m.logoUrl as string]),
);
const ALLOWED_HOST = "cdn.robinhood.com";
const MAX_BYTES = 512 * 1024;
const DAY = 86_400;

export async function GET(_req: Request, ctx: RouteContext<"/api/logo/[address]">) {
  const { address } = await ctx.params;
  const url = LOGOS.get(address.toLowerCase());
  if (!url || new URL(url).hostname !== ALLOWED_HOST) return notFound();
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8_000),
      next: { revalidate: 7 * DAY },
    });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return notFound();
    const body = await res.arrayBuffer();
    if (body.byteLength > MAX_BYTES) return notFound();
    return new Response(body, {
      headers: {
        "content-type": type,
        "cache-control": `public, max-age=${DAY}, s-maxage=${7 * DAY}, stale-while-revalidate=${30 * DAY}`,
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return notFound();
  }
}

function notFound() {
  // Short cache so a temporarily unreachable CDN is retried soon.
  return new Response(null, { status: 404, headers: { "cache-control": "public, max-age=300" } });
}
