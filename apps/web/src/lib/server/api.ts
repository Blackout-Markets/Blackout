import { createApi, watchEscrow, WebhookHub } from "@blackout/api";
import { DEFAULT_CHAIN, localAnvil, robinhoodTestnet } from "@blackout/chains";
import { canonicalMarkets } from "@blackout/market-data";
import { clientFor, lookupReceipt, receiptContracts } from "./receipts";
import { relay } from "./relay";

const CHAINS = [robinhoodTestnet.id, localAnvil.id];

/** `BLACKOUT_API_KEYS="alice:bk_xxx,bob:bk_yyy"`. Unset = open API; webhooks then refuse (they need a key owner). */
function apiKeys(): Record<string, string> | undefined {
  const raw = process.env.BLACKOUT_API_KEYS?.trim();
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const [name, key] = pair.split(":").map((x) => x.trim());
    if (name && key && key.length >= 16) out[key] = name;
  }
  return Object.keys(out).length ? out : undefined;
}

/** One hub per server process (kept on globalThis across dev HMR). In memory: subscriptions reset on restart. */
const g = globalThis as { __blackoutHub?: WebhookHub };
export const webhookHub = (g.__blackoutHub ??= (() => {
  const hub = new WebhookHub({ allowInsecure: process.env.NODE_ENV !== "production" });
  hub.start();
  // settlement.* events come from T1 escrow logs on every chain this app has a deployment for
  for (const chainId of CHAINS) {
    void receiptContracts(chainId)
      .then(async (c) => {
        const client = clientFor(chainId);
        if (!c?.escrow || !client) return;
        const head = await client.getBlockNumber();
        watchEscrow(hub, { client, escrow: c.escrow, chainId, fromBlock: head + 1n }).start();
      })
      .catch(() => undefined);
  }
  return hub;
})());

/** REST v1 handler (packages/api). Same relay and deployment lookup as the web app; no keys held server-side. */
export const apiV1 = createApi({
  relay,
  defaultChainId: DEFAULT_CHAIN.id,
  chainIds: CHAINS,
  markets: (chainId) => canonicalMarkets().filter((m) => m.chainId === chainId),
  escrow: async (chainId) => (await receiptContracts(chainId))?.escrow,
  client: clientFor,
  receipt: lookupReceipt,
  webhooks: webhookHub,
  apiKeys: apiKeys(),
});
