import { ZKPASS_EVM_ALLOCATOR } from "@blackout/proofs";
import { alertWebhook, codeCheck, createApi, governanceCheck, Monitor, rpcCheck, watchAgentAccounts, watchEscrow, watchExternalProofs, watchProofGates, watcherCheck, watchTimelock, watchVault, webhookCheck, WebhookHub, type Check, type ZkPassConfig, type ZkPassSchema } from "@blackout/api";
import { getAddress, isAddress } from "viem";
import { DEFAULT_CHAIN, localAnvil, robinhoodMainnet, robinhoodTestnet } from "@blackout/chains";
import { canonicalMarkets } from "@blackout/market-data";
import { clientFor, lookupReceipt, readJson, receiptContracts } from "./receipts";
import { relay } from "./relay";

// mainnet 4663 is live (unaudited, internally reviewed); testnet stays the default chain
const CHAINS = [robinhoodTestnet.id, robinhoodMainnet.id, localAnvil.id];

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

/** One hub + monitor per server process (kept on globalThis across dev HMR). In memory: subscriptions reset on restart. */
const g = globalThis as { __blackoutHub?: WebhookHub; __blackoutMonitor?: Monitor };
/** Filled as deployments are discovered; the monitor reads the same array. */
const checks: Check[] = [];
export const webhookHub = (g.__blackoutHub ??= (() => {
  const hub = new WebhookHub({ allowInsecure: process.env.NODE_ENV !== "production" });
  hub.start();
  // settlement.* events come from T1 escrow logs on every chain this app has a deployment for
  for (const chainId of CHAINS) {
    void receiptContracts(chainId)
      .then(async (c) => {
        const client = clientFor(chainId);
        if (!c?.escrow || !client) return;
        checks.push(rpcCheck(chainId, client, Number(process.env.BLACKOUT_MAX_HEAD_AGE_SEC ?? 120)));
        for (const [name, addr] of Object.entries({ escrow: c.escrow, engine: c.engine, proofRegistry: c.proofRegistry }))
          if (addr) checks.push(codeCheck(chainId, client, name, addr));
        const head = await client.getBlockNumber();
        const from = { client, chainId, fromBlock: head + 1n, logRange: c.logRange };
        const watchers = [watchEscrow(hub, { ...from, escrow: c.escrow })];
        if (c.vault) watchers.push(watchVault(hub, { ...from, vault: c.vault }));
        // AgentAccounts to watch: BLACKOUT_WATCH_ACCOUNTS="0xabc…,0xdef…" (explicit list; topic-only filters are spoofable)
        const accounts = (process.env.BLACKOUT_WATCH_ACCOUNTS ?? "").split(",").map((x) => x.trim()).filter((x) => isAddress(x)).map((x) => getAddress(x));
        if (accounts.length) watchers.push(watchAgentAccounts(hub, { ...from, accounts }));
        // zkPass: proof.registered / proof.consumed from the registry; agent.session_unlocked_by_proof from listed gates
        const zkd = await zkpassConfig.deployment(chainId);
        if (zkd?.registry) watchers.push(watchExternalProofs(hub, { ...from, registry: zkd.registry }));
        const gates = (process.env.BLACKOUT_WATCH_PROOF_GATES ?? "").split(",").map((x) => x.trim()).filter((x) => isAddress(x)).map((x) => getAddress(x));
        if (gates.length) watchers.push(watchProofGates(hub, { ...from, gates }));
        if (c.timelock) {
          // M7b: queued owner changes (AdminGate behind TimelockController); history from deploy so the queue is complete
          const tl = watchTimelock(hub, { ...from, fromBlock: c.fromBlock ?? 0n, timelock: c.timelock });
          watchers.push(tl);
          checks.push(governanceCheck(chainId, client, tl));
        }
        for (const w of watchers) {
          w.start();
          checks.push(watcherCheck(w));
        }
      })
      .catch(() => undefined);
  }
  checks.push(webhookCheck(hub));
  return hub;
})());

/**
 * Health + alerting (M6c). GET /api/health serves the snapshot; transitions go to BLACKOUT_ALERT_WEBHOOK_URL
 * (Slack/Discord incoming webhook) when set, otherwise to the server log.
 */
export const monitor = (g.__blackoutMonitor ??= (() => {
  const url = process.env.BLACKOUT_ALERT_WEBHOOK_URL?.trim();
  const m = new Monitor({
    checks,
    onAlert: url ? alertWebhook(url) : (a) => console.warn(`[alert] ${a.state} ${a.severity} ${a.check}: ${a.detail}`),
  });
  m.start(Number(process.env.BLACKOUT_MONITOR_INTERVAL_MS ?? 30_000));
  return m;
})());

/**
 * BLACKOUT × zkPass (docs/ZKPASS_INTEGRATION.md). Public config only: the DevHub app id and the schema list come from
 * env (`BLACKOUT_ZKPASS_APP_ID`, `BLACKOUT_ZKPASS_SCHEMAS` = JSON array of {schemaId,label,predicate,use}); contract
 * addresses from deployments/zkpass-chain-<id>.json. Nothing configured = every module reports PLANNED.
 */
function zkpassSchemas(): ZkPassSchema[] {
  try {
    const raw = JSON.parse(process.env.BLACKOUT_ZKPASS_SCHEMAS ?? "[]") as ZkPassSchema[];
    return raw.filter((x) => typeof x?.schemaId === "string" && x.schemaId.length > 0 && x.schemaId.length <= 32 && typeof x.label === "string");
  } catch {
    return [];
  }
}
export const zkpassConfig: ZkPassConfig = {
  appId: process.env.BLACKOUT_ZKPASS_APP_ID?.trim() || undefined,
  schemas: zkpassSchemas(),
  deployment: async (chainId) => {
    const j = await readJson(`zkpass-chain-${chainId}.json`);
    if (!j) return undefined;
    const a = (k: string) => (typeof j[k] === "string" && isAddress(j[k] as string) ? getAddress(j[k] as string) : undefined);
    return { chainId, verifier: a("ZkPassVerifier"), registry: a("ExternalProofRegistry"), condition: a("ZkPassProofCondition"), allocator: a("zkPassAllocator") ?? ZKPASS_EVM_ALLOCATOR, conditionListed: j.conditionListed === true };
  },
};

/** REST v1 handler (packages/api). Same relay and deployment lookup as the web app; no keys held server-side. */
export const apiV1 = createApi({
  relay,
  defaultChainId: DEFAULT_CHAIN.id,
  chainIds: CHAINS,
  markets: (chainId) => canonicalMarkets().filter((m) => m.chainId === chainId),
  escrow: async (chainId) => (await receiptContracts(chainId))?.escrow,
  agreements: async (chainId) => {
    const t1 = await readJson(`chain-${chainId}.json`);
    const a = (k: string) => (typeof t1?.[k] === "string" && isAddress(t1[k] as string) ? getAddress(t1[k] as string) : undefined);
    const engine = a("AgreementEngine");
    const factory = a("SettlementFactory");
    if (!engine || !factory) return undefined;
    const zk = await readJson(`zkpass-chain-${chainId}.json`);
    const zkpass = typeof zk?.ZkPassProofCondition === "string" && isAddress(zk.ZkPassProofCondition as string) ? getAddress(zk.ZkPassProofCondition as string) : undefined;
    return {
      engine,
      factory,
      registry: a("SettlementRegistry"),
      time: a("TimeCondition"),
      deadline: a("DeadlineCondition"),
      settlement: a("SettlementCondition"),
      attestation: a("AttestationCondition"),
      composite: a("CompositeCondition"),
      objection: a("ObjectionCondition"),
      priceTrigger: a("PriceTriggerCondition"),
      zkpass,
    };
  },
  client: clientFor,
  receipt: lookupReceipt,
  webhooks: webhookHub,
  apiKeys: apiKeys(),
  zkpass: zkpassConfig,
});
