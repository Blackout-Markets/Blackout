import { createHash } from "node:crypto";
import { MARKETS } from "@/lib/markets";

export const runtime = "nodejs";

/**
 * GET /api/logo/:tokenAddress
 * Same-origin logo for a registry Stock Token, resolved server-side (visitors never hit a third-party host):
 *   1. the issuer logo in Robinhood's registry (cdn.robinhood.com), unless it is the generic Robinhood token
 *      mark (today every token gets that same feather, so in practice this step yields nothing);
 *   2. the company logo for the token's ticker from Financial Modeling Prep's public image endpoint
 *      (third-party, not issuer-published: used for recognition only, never for identity, which stays the
 *      contract address);
 *   3. 404, and the UI shows the ticker monogram.
 * Only registry tokens are resolved, keyed by address, against two fixed hosts: not an open proxy.
 */
const TOKENS = new Map(MARKETS.map((m) => [m.tokenAddress.toLowerCase(), { logoUrl: m.logoUrl, symbol: m.symbol }]));
const REGISTRY_HOST = "cdn.robinhood.com";
const MAX_BYTES = 512 * 1024;
const DAY = 86_400;
/**
 * sha256 of the generic Robinhood feather the registry CDN serves for every Stock Token (all 203 logoUrls
 * returned this exact 180x180 PNG, checked 2026-11-20). Not an issuer logo, so it counts as "no logo".
 */
const GENERIC_MARKS = new Set(["3acff25ee4e8f842d245c315002965c712c7f42f00fff4377e1ad8ce88d78ab1"]);
/**
 * Placeholders the ticker source returns instead of a company logo (a bare "i" glyph, seen for SHY/SLV;
 * sha256 of the 547-byte PNG, checked 2026-11-20).
 */
const PLACEHOLDERS = new Set(["e2e412bfa41dde6f425bf4e428f3aa52f4b7d4e5a8ceab052dd4d8fc3f2919ff"]);
/**
 * Tickers whose ticker-source image is not the current company's logo (visual audit of all 203, 2026-11-20):
 * a predecessor SPAC or old name (OKLO, DJT, PENG, IREN), a previous holder of the ticker (FLY, SPCX),
 * a photo (TSEM), a generic coin (BMNR), a sub-brand (DIS shows Disney+), or another brand's mark (LHX, SOFI, IONQ). These show the monogram.
 */
const WRONG_TICKER_LOGO = new Set(["OKLO", "DJT", "PENG", "IREN", "FLY", "SPCX", "TSEM", "BMNR", "LHX", "SOFI", "IONQ", "DIS"]);

async function image(url: string): Promise<{ body: ArrayBuffer; type: string; sha: string } | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000), next: { revalidate: 7 * DAY } });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return undefined;
    const body = await res.arrayBuffer();
    if (body.byteLength === 0 || body.byteLength > MAX_BYTES) return undefined;
    return { body, type, sha: createHash("sha256").update(Buffer.from(body)).digest("hex") };
  } catch {
    return undefined;
  }
}

export async function GET(_req: Request, ctx: RouteContext<"/api/logo/[address]">) {
  const { address } = await ctx.params;
  const t = TOKENS.get(address.toLowerCase());
  if (!t) return notFound(DAY);

  let hit: (NonNullable<Awaited<ReturnType<typeof image>>> & { source: string }) | undefined;
  if (t.logoUrl && new URL(t.logoUrl).hostname === REGISTRY_HOST) {
    const r = await image(t.logoUrl);
    if (r && !GENERIC_MARKS.has(r.sha)) hit = { ...r, source: "robinhood-registry" };
  }
  if (!hit && /^[A-Z0-9.-]{1,10}$/.test(t.symbol) && !WRONG_TICKER_LOGO.has(t.symbol)) {
    const r = await image(`https://financialmodelingprep.com/image-stock/${encodeURIComponent(t.symbol)}.png`);
    if (r && !PLACEHOLDERS.has(r.sha)) hit = { ...r, source: "financialmodelingprep" };
  }
  if (!hit) return notFound();

  return new Response(hit.body, {
    headers: {
      "content-type": hit.type,
      "cache-control": `public, max-age=${DAY}, s-maxage=${7 * DAY}, stale-while-revalidate=${30 * DAY}`,
      "x-content-type-options": "nosniff",
      "x-logo-source": hit.source,
    },
  });
}

function notFound(maxAge = 3600) {
  return new Response(null, { status: 404, headers: { "cache-control": `public, max-age=${maxAge}` } });
}
