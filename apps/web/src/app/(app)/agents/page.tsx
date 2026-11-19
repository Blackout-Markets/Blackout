import type { Metadata } from "next";
import { getAddress } from "viem";
import { robinhoodTestnet } from "@blackout/chains";
import { PolicyBuilder } from "@/components/agents/policy-builder";
import { MARKETS } from "@/lib/markets";
import { receiptContracts } from "@/lib/server/receipts";

export const metadata: Metadata = { title: "Agent Control Center" };
export const dynamic = "force-dynamic";

/** USDG on Robinhood Chain (docs cache). 6 decimals. Policy caps are denominated in it. */
const USDG = { symbol: "USDG", address: getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"), decimals: 6 };

export default async function Page() {
  const chainId = robinhoodTestnet.id;
  const escrow = (await receiptContracts(chainId))?.escrow;
  const markets = MARKETS.map((m) => ({ symbol: m.symbol, address: getAddress(m.tokenAddress) }));
  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Module M5 · Robinhood Chain Testnet {chainId}</p>
      <h1 className="display mt-3 text-4xl sm:text-5xl">Agent Control Center</h1>
      <p className="mt-4 max-w-2xl text-fg-2">
        Give an agent a key that can trade inside limits you sign, and nothing else. The policy is checked off-chain by
        the API and MCP server; the on-chain grant on your AgentAccount enforces the same caps, contracts and expiry even
        if those checks are bypassed.
      </p>
      <ul className="mt-6 max-w-3xl space-y-1 border-l-2 border-line pl-3 font-mono text-xs leading-relaxed text-fg-2">
        <li>Funds stay in the AgentAccount. The agent key only holds gas and calls executeAsSession.</li>
        <li>Withdraw is not grantable. Native value transfers are refused on-chain.</li>
        <li>Revoke bumps the session epoch: every grant for that key dies at once.</li>
      </ul>
      <PolicyBuilder chainId={chainId} markets={markets} escrow={escrow} usd={USDG} />
    </main>
  );
}
