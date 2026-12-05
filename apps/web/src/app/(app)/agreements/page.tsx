import type { Metadata } from "next";
import { appChain, chainLabel, type AppChainId } from "@/lib/chain";
import { erc20Abi, getAddress, isAddress, type Address } from "viem";
import { AgreementsApp } from "@/components/agreements/agreements-app";
import { clientFor, readJson } from "@/lib/server/receipts";
import { zkpassConfig } from "@/lib/server/api";
import { zkpassStatus } from "@blackout/api";

export const metadata: Metadata = { title: "Programmable Agreements" };
export const dynamic = "force-dynamic";

async function assets(CHAIN: AppChainId): Promise<{ address: Address; symbol: string; decimals: number }[]> {
  const t1 = await readJson(`chain-${CHAIN}.json`);
  const list = ((t1?.assets as string[] | undefined) ?? []).filter((a) => isAddress(a)).map((a) => getAddress(a));
  const client = clientFor(CHAIN);
  if (!client) return [];
  const out = await Promise.all(
    list.map(async (address) => {
      try {
        const [symbol, decimals] = await Promise.all([
          client.readContract({ address, abi: erc20Abi, functionName: "symbol" }),
          client.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
        ]);
        return { address, symbol, decimals };
      } catch {
        return undefined;
      }
    }),
  );
  return out.filter((x): x is NonNullable<typeof x> => !!x);
}

const BLOCKS = [
  ["Attest", "A named wallet confirms (delivery, milestone, arbiter)."],
  ["Time", "Release at or after a date; deadlines inside branches."],
  ["Settlement", "Another BLACKOUT deal must settle first (chained deals)."],
  ["Unless", "Optimistic: pays after a window unless the objector objects."],
  ["Price", "Pays once a Chainlink-style feed crosses a threshold (fresh rounds after creation only)."],
  ["All / Any / k-of-n", "Nest the blocks above, up to 4 levels, 8 per group."],
] as const;

/** Address -> human label for the condition chain shown on each agreement. */
const CONDITION_LABELS: [source: "chain" | "zkpass", key: string, label: string][] = [
  ["chain", "TimeCondition", "Time"],
  ["chain", "DeadlineCondition", "Deadline"],
  ["chain", "SettlementCondition", "Settlement"],
  ["chain", "AttestationCondition", "Attestation"],
  ["chain", "ObjectionCondition", "Objection"],
  ["chain", "PriceTriggerCondition", "Price"],
  ["chain", "CompositeCondition", "Composite"],
  ["zkpass", "ZkPassProofCondition", "zkPass proof"],
];

async function conditionLabels(CHAIN: AppChainId): Promise<Record<string, string>> {
  const [chain, zkpass] = await Promise.all([readJson(`chain-${CHAIN}.json`), readJson(`zkpass-chain-${CHAIN}.json`)]);
  const out: Record<string, string> = {};
  for (const [source, key, label] of CONDITION_LABELS) {
    const value = (source === "zkpass" ? zkpass : chain)?.[key];
    if (typeof value === "string" && isAddress(value)) out[value.toLowerCase()] = label;
  }
  return out;
}

export default async function Page() {
  const CHAIN = await appChain();
  const list = await assets(CHAIN);
  const labels = await conditionLabels(CHAIN);
  const zk = await zkpassStatus(zkpassConfig, CHAIN);
  const zkDeploy = await readJson(`zkpass-chain-${CHAIN}.json`);
  const zkCondition =
    typeof zkDeploy?.ZkPassProofCondition === "string" && isAddress(zkDeploy.ZkPassProofCondition as string)
      ? getAddress(zkDeploy.ZkPassProofCondition as string)
      : undefined;
  const zkpass = {
    available: zk.modules.proofGatedSettlement === "LIVE",
    status: zk.modules.proofGatedSettlement,
    condition: zkCondition,
    schemas: zkpassConfig.schemas.map((s) => ({ schemaId: s.schemaId, label: s.label, predicate: s.predicate })),
  };
  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Module M1 · Programmable Agreements · {chainLabel(CHAIN)}</p>
      <h1 className="display mt-3 text-4xl sm:text-5xl">Agreements</h1>
      <p className="mt-4 max-w-2xl text-fg-2">
        Lock tokens in AgreementEngine with conditions. Anyone can release them to the payee once every condition holds,
        and anyone can return them to the payer after the deadline. No admin key can move the funds.
      </p>
      <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {BLOCKS.map(([t, d]) => (
          <div key={t} className="rounded-md border border-line p-4">
            <p className="label">{t}</p>
            <p className="mt-2 text-sm text-fg-2">{d}</p>
          </div>
        ))}
      </div>
      <section className="mt-10">
        {list.length ? (
          <AgreementsApp chainId={CHAIN} assets={list} zkpass={zkpass} conditionLabels={labels} />
        ) : (
          <p className="text-sm text-fg-2">AgreementEngine or its assets could not be read on chain {CHAIN} right now.</p>
        )}
      </section>
      <p className="mt-8 break-words font-mono text-xs text-fg-3 [overflow-wrap:anywhere]">
        API: GET /api/v1/agreements/templates · POST /api/v1/agreements · POST /api/v1/agreements/:id/(status|attest|object|finalize|refund).
        Internally reviewed, not independently audited.
      </p>
    </main>
  );
}
