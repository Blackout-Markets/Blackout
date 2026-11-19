import { z } from "zod";
import { Address, ChainId, UnixSeconds, DecimalString } from "./primitives";

/** Raw per-session status as published by Robinhood's assets API (e.g. TRADING_STATUS_TRADABLE). */
export const SessionCapability = z.object({
  whole: z.string().optional(),
  fractional: z.string().optional(),
});

/** Brief §8.1. A market is identified by (chainId, tokenAddress) — never by ticker alone. */
export const Market = z.object({
  chainId: ChainId,
  symbol: z.string().min(1),
  name: z.string().min(1),
  tokenAddress: Address,
  decimals: z.number().int().min(0).max(36),
  underlyingType: z.enum(["equity", "etf", "other"]),
  priceFeed: Address.optional(),
  uiMultiplier: DecimalString.optional(),
  /** Official issuer logo as published by Robinhood's assets registry (cdn.robinhood.com). */
  logoUrl: z.string().url().optional(),
  isin: z.string().optional(),
  tradingCapabilities: z.object({
    market: SessionCapability.optional(),
    extended: SessionCapability.optional(),
    overnight: SessionCapability.optional(),
  }),
  /** true only when tokenAddress matched the canonical registry. */
  verified: z.boolean(),
  /** "canonical" = Robinhood registry; "test" = BLACKOUT-deployed mock on a test network. */
  source: z.enum(["canonical", "test"]),
});
export type Market = z.infer<typeof Market>;

/** Brief §8.2 reference price. */
export const ReferencePrice = z.object({
  chainId: ChainId,
  tokenAddress: Address,
  feed: Address,
  /** Normalised to 18 decimals, as a decimal string. */
  price: DecimalString,
  feedDecimals: z.number().int(),
  updatedAt: UnixSeconds,
  maxAgeSeconds: z.number().int().positive(),
  stale: z.boolean(),
});
export type ReferencePrice = z.infer<typeof ReferencePrice>;

export const MarketKey = (m: Pick<Market, "chainId" | "tokenAddress">) =>
  `${m.chainId}:${m.tokenAddress.toLowerCase()}` as const;
