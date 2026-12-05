import type { Metadata } from "next";
import { getAddress } from "viem";
import { zkpassStatus } from "@blackout/api";
import { appChain, chainLabel } from "@/lib/chain";
import { AgentProof, ShieldedAgentProof } from "@/components/agents/agent-proof";
import { AgentLive } from "@/components/agents/agent-live";
import { AgentZkPassGate } from "@/components/agents/agent-zkpass-gate";
import { PolicyBuilder } from "@/components/agents/policy-builder";
import { MARKETS } from "@/lib/markets";
import { zkpassConfig } from "@/lib/server/api";
import { receiptContracts } from "@/lib/server/receipts";

export const metadata: Metadata = { title: "Agent Control Center" };
export const dynamic = "force-dynamic";

/** USDG on Robinhood Chain (docs cache). 6 decimals. Policy caps are denominated in it. */
const USDG = { symbol: "USDG", address: getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"), decimals: 6 };

export default async function Page() {
  const chainId = await appChain();
  const escrow = (await receiptContracts(chainId))?.escrow;
  const markets = MARKETS.map((m) => ({ symbol: m.symbol, address: getAddress(m.tokenAddress) }));
  const zk = await zkpassStatus(zkpassConfig, chainId);
  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Module M5 · {chainLabel(chainId)}</p>
      <h1 className="display mt-3 text-4xl sm:text-5xl">Agent Control Center</h1>
      <p className="mt-4 max-w-2xl text-fg-2">
        Give an agent a key that can trade inside limits you sign, and nothing else. The policy is checked off-chain by
        the API and MCP server; the on-chain grant on your AgentAccount enforces the same caps, contracts and expiry even
        if those checks are bypassed.
      </p>

      <AgentZkPassGate
        gate={zk.modules.proofGatedAgentAuthority}
        transgate={zk.modules.transgate}
        appId={zk.appId}
        schemas={zkpassConfig.schemas}
      />
      <PolicyBuilder chainId={chainId} markets={markets} escrow={escrow} usd={USDG} />
      <AgentLive chainId={chainId} />
      <AgentProof />
      <ShieldedAgentProof />
    </main>
  );
}
