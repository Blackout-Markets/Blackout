import { z } from "zod";

/**
 * Shape of Robinhood's canonical Stock Token registry (GET https://api.robinhood.com/rhj/assets).
 * Validated at the boundary: an upstream schema change fails loudly instead of yielding wrong markets.
 */
const Status = z.string();
export const RhjAsset = z.object({
  id: z.string(),
  tokenSymbol: z.string(),
  tokenName: z.string(),
  deployments: z.array(
    z.object({
      contractAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      chainId: z.number().int(),
      networkName: z.string(),
    }).passthrough(),
  ),
  currentMultiplier: z.string(),
  pendingMultiplier: z.string(),
  status: z.string(),
  logoUrl: z.string().optional(),
  tradingCapabilities: z.object({
    market: z.object({ whole: Status, fractional: Status }).partial().optional(),
    extended: z.object({ whole: Status, fractional: Status }).partial().optional(),
    overnight: z.object({ whole: Status, fractional: Status }).partial().optional(),
  }),
  tokenDecimals: z.number().int(),
  isin: z.string().optional(),
});
export type RhjAsset = z.infer<typeof RhjAsset>;

export const RhjResponse = z.object({ assets: z.array(RhjAsset) });

export const RHJ_ASSETS_URL = "https://api.robinhood.com/rhj/assets";
