import { localAnvil, robinhoodMainnet, robinhoodTestnet, rpcUrlsFor } from "@blackout/chains";
import { createConfig, fallback, http, injected } from "wagmi";

/**
 * Wallet discovery via EIP-6963 (multiInjectedProviderDiscovery is on by default), so every
 * installed browser wallet shows up — no WalletConnect project id or relay needed for M0.
 * RPC overrides come from env so a provider URL (e.g. Alchemy) never lands in source.
 */
const rpc = {
  testnet: process.env.NEXT_PUBLIC_RPC_TESTNET || undefined,
  mainnet: process.env.NEXT_PUBLIC_RPC_MAINNET || undefined,
};

export const wagmiConfig = createConfig({
  chains: [robinhoodTestnet, robinhoodMainnet, localAnvil],
  connectors: [injected()],
  ssr: true,
  transports: {
    [robinhoodTestnet.id]: fallback(rpcUrlsFor(robinhoodTestnet, rpc.testnet).map((u) => http(u, { timeout: 8_000, retryCount: 1 }))),
    [robinhoodMainnet.id]: fallback(rpcUrlsFor(robinhoodMainnet, rpc.mainnet).map((u) => http(u, { timeout: 8_000, retryCount: 1 }))),
    [localAnvil.id]: http(),
  },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}

export const TARGET_CHAIN = robinhoodTestnet;

export function rpcOverride(chainId: number): string | undefined {
  return chainId === robinhoodTestnet.id ? rpc.testnet : chainId === robinhoodMainnet.id ? rpc.mainnet : undefined;
}
