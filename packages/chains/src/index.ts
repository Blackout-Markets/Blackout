import { defineChain, type Chain } from "viem";

/**
 * Robinhood Chain (Arbitrum Orbit). Sources: docs.robinhood.com/chain/connecting (verified 2026-11).
 * Only public endpoints here — provider URLs with API keys belong in env, never in this package.
 */
export const robinhoodTestnet = defineChain({
  id: 46630,
  name: "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://explorer.testnet.chain.robinhood.com" } },
  testnet: true,
});

export const robinhoodMainnet = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

export const localAnvil = defineChain({
  id: 31337,
  name: "Anvil (local)",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
  testnet: true,
});

export const SUPPORTED_CHAINS = [robinhoodTestnet, robinhoodMainnet, localAnvil] as const;
export type SupportedChainId = (typeof SUPPORTED_CHAINS)[number]["id"];

/** Chain the app targets by default. Mainnet is never the default (brief §31). */
export const DEFAULT_CHAIN = robinhoodTestnet;

/**
 * Public (keyless) fallback RPCs, tried after the official endpoint. Verified 2026-11-18:
 * robinhood.drpc.org serves 4663 on the free tier; drpc's testnet requires a paid plan, so
 * testnet has no public fallback — set NEXT_PUBLIC_RPC_TESTNET to a keyed provider via env if needed.
 */
export const PUBLIC_FALLBACK_RPCS: Record<number, readonly string[]> = {
  46630: [],
  4663: ["https://robinhood.drpc.org"],
};

export function rpcUrlsFor(chain: Chain, override?: string): string[] {
  const urls = [override, ...chain.rpcUrls.default.http, ...(PUBLIC_FALLBACK_RPCS[chain.id] ?? [])];
  return [...new Set(urls.filter((u): u is string => !!u))];
}

export function chainById(id: number): Chain | undefined {
  return SUPPORTED_CHAINS.find((c) => c.id === id);
}

export function explorerAddressUrl(chainId: number, address: string): string | undefined {
  const base = chainById(chainId)?.blockExplorers?.default.url;
  return base ? `${base}/address/${address}` : undefined;
}

export function explorerTxUrl(chainId: number, hash: string): string | undefined {
  const base = chainById(chainId)?.blockExplorers?.default.url;
  return base ? `${base}/tx/${hash}` : undefined;
}
