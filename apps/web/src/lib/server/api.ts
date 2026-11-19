import { createApi } from "@blackout/api";
import { DEFAULT_CHAIN, localAnvil, robinhoodTestnet } from "@blackout/chains";
import { canonicalMarkets } from "@blackout/market-data";
import { clientFor, lookupReceipt, receiptContracts } from "./receipts";
import { relay } from "./relay";

/** REST v1 handler (packages/api). Same relay and deployment lookup as the web app; no keys held server-side. */
export const apiV1 = createApi({
  relay,
  defaultChainId: DEFAULT_CHAIN.id,
  chainIds: [robinhoodTestnet.id, localAnvil.id],
  markets: (chainId) => canonicalMarkets().filter((m) => m.chainId === chainId),
  escrow: async (chainId) => (await receiptContracts(chainId))?.escrow,
  client: clientFor,
  receipt: lookupReceipt,
});
