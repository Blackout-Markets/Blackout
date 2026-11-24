import { cookies } from "next/headers";
import { robinhoodMainnet, robinhoodTestnet } from "@blackout/chains";

/** Network the app pages run on: mainnet 4663. Testnet 46630 only when the `bk_chain=46630` cookie is set by hand. */
export const APP_CHAINS = [robinhoodTestnet.id, robinhoodMainnet.id] as const;
export type AppChainId = (typeof APP_CHAINS)[number];
export const CHAIN_COOKIE = "bk_chain";

export function chainLabel(id: number): string {
  return id === robinhoodMainnet.id ? `Robinhood Chain ${id}` : `Robinhood Chain Testnet ${id}`;
}

export async function appChain(): Promise<AppChainId> {
  const v = Number((await cookies()).get(CHAIN_COOKIE)?.value);
  return v === robinhoodTestnet.id ? robinhoodTestnet.id : robinhoodMainnet.id;
}
