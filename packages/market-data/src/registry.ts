import { getAddressLower, type Market } from "./internal";
import { RhjResponse, type RhjAsset } from "./rhj";
import snapshot from "../data/rhj-assets.snapshot.json" with { type: "json" };

export const SNAPSHOT_FETCHED_AT: string = snapshot.fetchedAt;

const TRADABLE = "TRADING_STATUS_TRADABLE";

/** Display name without the issuer suffix. */
function cleanName(tokenName: string): string {
  return tokenName.replace(/\s*•\s*Robinhood Token\s*$/u, "").trim();
}

/**
 * The registry does not publish asset class. We derive "etf" from the fund name; anything else is
 * "equity". Flagged as derived in docs (T2_MARKET_PROTOCOL.md) — never used for eligibility.
 */
const ETF_NAME = /\bETF\b|\bFund\b|\b(SPDR|iShares|Vanguard|Invesco|VanEck|ProShares|Direxion|WisdomTree|Global X)\b/i;

function deriveUnderlying(name: string): Market["underlyingType"] {
  return ETF_NAME.test(name) ? "etf" : "equity";
}

export function toMarkets(assets: RhjAsset[]): Market[] {
  const out: Market[] = [];
  for (const a of assets) {
    if (a.status !== "ASSET_STATUS_ACTIVE") continue;
    for (const d of a.deployments) {
      if (d.chainId !== 4663) continue; // canonical registry only lists mainnet deployments today
      const name = cleanName(a.tokenName);
      out.push({
        chainId: 4663,
        symbol: a.tokenSymbol,
        name,
        tokenAddress: getAddressLower(d.contractAddress),
        decimals: a.tokenDecimals,
        underlyingType: deriveUnderlying(name),
        uiMultiplier: a.currentMultiplier || undefined,
        logoUrl: a.logoUrl || undefined,
        isin: a.isin || undefined,
        tradingCapabilities: {
          market: a.tradingCapabilities.market,
          extended: a.tradingCapabilities.extended,
          overnight: a.tradingCapabilities.overnight,
        },
        verified: true,
        source: "canonical",
      });
    }
  }
  return out.sort((x, y) => x.symbol.localeCompare(y.symbol));
}

/** Canonical mainnet markets from the bundled snapshot (refresh with `pnpm snapshot:refresh`). */
export function canonicalMarkets(): Market[] {
  return toMarkets(RhjResponse.parse(snapshot).assets);
}

export type Session = "market" | "extended" | "overnight";

/** True only if the registry explicitly marks the session tradable. Unknown = not tradable (brief §26). */
export function isTradable(m: Market, session: Session, mode: "whole" | "fractional" = "whole"): boolean {
  return m.tradingCapabilities[session]?.[mode] === TRADABLE;
}

/**
 * Canonical lookup is by (chainId, address). Symbol lookup exists for UX but returns the market
 * only when exactly one canonical address carries that symbol.
 */
export function findByAddress(markets: Market[], chainId: number, address: string): Market | undefined {
  const a = address.toLowerCase();
  return markets.find((m) => m.chainId === chainId && m.tokenAddress.toLowerCase() === a);
}

export function findBySymbol(markets: Market[], chainId: number, symbol: string): Market | undefined {
  const hits = markets.filter((m) => m.chainId === chainId && m.symbol.toUpperCase() === symbol.toUpperCase());
  return hits.length === 1 ? hits[0] : undefined;
}
