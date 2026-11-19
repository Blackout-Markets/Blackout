import type { Metadata } from "next";
import { getAddress } from "viem";
import { robinhoodTestnet } from "@blackout/chains";
import { CoordinationDesk, type DeskMarket } from "@/components/coordination/desk";
import { PrivacyBadge } from "@/components/privacy-badge";
import { MARKETS } from "@/lib/markets";

export const metadata: Metadata = { title: "Private RFQ" };

/** USDG on Robinhood Chain (docs cache). 6 decimals. */
const USDG = { symbol: "USDG", address: getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"), decimals: 6 };

export default function Page() {
  const markets: DeskMarket[] = MARKETS.map((m) => ({
    symbol: m.symbol,
    name: m.name,
    address: getAddress(m.tokenAddress),
    decimals: m.decimals,
  }));
  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="label">Module M2 · Robinhood Chain Testnet {robinhoodTestnet.id}</p>
          <h1 className="display mt-3 text-4xl sm:text-5xl">Private RFQ</h1>
          <p className="mt-4 max-w-2xl text-fg-2">
            Ask a few counterparties for a block price without showing the market your size. Requests and quotes are
            encrypted end to end between wallets. The relay checks signatures and expiry and only ever holds ciphertext.
          </p>
        </div>
        <PrivacyBadge mode="PRIVATE_COORDINATION" preview />
      </div>
      <p className="mt-6 max-w-3xl border-l-2 border-warn pl-3 font-mono text-xs leading-relaxed text-fg-2">
        Dev preview. The relay runs inside this app and keeps state in memory, so a restart clears it. Accepted terms
        settle through the T1 escrow, which is public: this mode hides the negotiation, not the settlement. Shielded
        settlement arrives with M3.
      </p>
      <CoordinationDesk
        chainId={robinhoodTestnet.id}
        markets={markets}
        settlement={USDG}
        allowTestWallet={process.env.NODE_ENV !== "production"}
      />
    </main>
  );
}
