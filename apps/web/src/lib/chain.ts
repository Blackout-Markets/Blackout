import { cookies } from "next/headers";
import { robinhoodMainnet, robinhoodTestnet } from "@blackout/chains";

/** Network the app pages run on, from the `bk_chain` cookie set by the header switch. Testnet unless mainnet is picked. */
export const APP_CHAINS = [robinhoodTestnet.id, robinhoodMainnet.id] as const;
export type AppChainId = (typeof APP_CHAINS)[number];
export const CHAIN_COOKIE = "bk_chain";

export function chainLabel(id: number): string {
  return id === robinhoodMainnet.id ? `Robinhood Chain ${id}` : `Robinhood Chain Testnet ${id}`;
}

export async function appChain(): Promise<AppChainId> {
  const v = Number((await cookies()).get(CHAIN_COOKIE)?.value);
  return v === robinhoodMainnet.id ? robinhoodMainnet.id : robinhoodTestnet.id;
}
