/**
 * M5c demo: a scripted "model" drives the BLACKOUT MCP server over a real MCP client/transport, on anvil.
 *   agent (session key on an AgentAccount) opens a private RFQ -> two invitees quote (one over the limit)
 *   -> agent decrypts + checks quotes, the bad one is refused -> agent accepts the good one
 *   -> counterparty opens the escrow deal, links it and funds -> agent funds via executeAsSession -> CLOSED
 *   Negatives: dry runs send nothing, over-cap RFQ denied by policy, idempotent replay, not-in-v1 tool.
 *
 *   anvil + DeployT1, forge build, then: DEMO_PRIVATE_KEY=0x… pnpm --filter @blackout/mcp demo
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { POLICY_TYPED, toSessionGrant } from "@blackout/agent-policy";
import { createApi } from "@blackout/api";
import { CoordinationRelay, randomCoordinationKey, type EscrowTerms } from "@blackout/private-rfq";
import { buildReceipt, ReceiptError } from "@blackout/proofs";
import { AgentPolicy } from "@blackout/schemas";
import { Blackout } from "@blackout/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type Abi, type Address, type Hex, createPublicClient, createWalletClient, erc20Abi, http, parseAbi, toFunctionSelector } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBlackoutMcp } from "../src/server";

const here = dirname(fileURLToPath(import.meta.url));
const contracts = resolve(here, "../../../contracts");
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const chain = { id: 31337, name: "anvil", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pub = createPublicClient({ chain, transport: http(rpc) });
if ((await pub.getChainId()) !== 31337) throw new Error("local demo only");
const dep = JSON.parse(readFileSync(resolve(contracts, "deployments/chain-31337.json"), "utf8"));
const art = (f: string, c: string) => {
  const j = JSON.parse(readFileSync(resolve(contracts, `out/${f}/${c}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};
type Acct = ReturnType<typeof privateKeyToAccount>;
const root = privateKeyToAccount(process.env.DEMO_PRIVATE_KEY as Hex);
const wallet = (a: Acct) => createWalletClient({ account: a, chain, transport: http(rpc) });
const W = wallet(root);
const wait = (hash: Hex) => pub.waitForTransactionReceipt({ hash });
const write = async (w: ReturnType<typeof wallet>, address: Address, abi: Abi, functionName: string, args: unknown[]) => {
  const { request, result } = await pub.simulateContract({ account: w.account, address, abi, functionName, args });
  const r = await wait(await w.writeContract(request));
  return { result, gas: r.gasUsed };
};
const Tok = art("MockToken.sol", "MockToken");
const AcctArt = art("AgentAccount.sol", "AgentAccount");
const escrowAbi = art("BilateralEscrow.sol", "BilateralEscrow").abi;
const deploy = async (a: { abi: Abi; bytecode: Hex }, args: unknown[]) => (await wait(await W.deployContract({ ...a, args }))).contractAddress!;

// ── chain setup ──
const usdg = await deploy(Tok, ["Test USDG", "USDG", 6]);
const nvda = await deploy(Tok, ["Test NVDA", "NVDA", 18]);
for (const t of [usdg, nvda]) await write(W, dep.SettlementFactory, parseAbi(["function setAsset(address,bool)"]), "setAsset", [t, true]);
const account = await deploy(AcctArt, ["0x433709009B8330FDa32311DF1C2AFA402eD8D009", root.address]);
const agent = privateKeyToAccount(generatePrivateKey());
const seller = privateKeyToAccount(generatePrivateKey());
const greedy = privateKeyToAccount(generatePrivateKey());
for (const a of [agent, seller, greedy]) await wait(await W.sendTransaction({ to: a.address, value: 10n ** 18n }));
await write(W, usdg, Tok.abi, "mint", [account, 5_000n * 10n ** 6n]);
await write(W, nvda, Tok.abi, "mint", [seller.address, 10n * 10n ** 18n]);

// ── owner signs a policy, grants the matching on-chain session ──
const now = Number((await pub.getBlock()).timestamp);
const policy = AgentPolicy.parse({
  owner: root.address,
  agentKey: agent.address,
  validAfter: now - 60,
  validUntil: now + 3600,
  allowedMarkets: [nvda, usdg], // usdg: the agent may lock USDG in agreements
  allowedContracts: [dep.BilateralEscrow, dep.AgreementEngine],
  allowedActions: ["CREATE_RFQ", "COUNTER", "ACCEPT", "FUND", "REFUND"],
  maxPerTradeUsd: "1000",
  maxDailyUsd: "1500",
  maxOpenIntents: 2,
  policyNonce: `0x${"0".repeat(63)}1`,
});
const T = "(address,address,address,uint256,address,uint256,uint64,bytes32)";
const AG = "(address,address,address,uint256,uint64,bytes32,(address,bytes)[])";
const g = toSessionGrant(
  policy,
  {
    FUND: [
      { target: usdg, selector: toFunctionSelector("approve(address,uint256)") },
      { target: dep.BilateralEscrow, selector: toFunctionSelector(`fund(bytes32,${T})`) },
      { target: dep.AgreementEngine, selector: toFunctionSelector(`create(${AG})`) },
    ],
    REFUND: [
      { target: dep.BilateralEscrow, selector: toFunctionSelector(`refund(bytes32,${T})`) },
      { target: dep.AgreementEngine, selector: toFunctionSelector(`refund(bytes32,${AG})`) },
    ],
  },
  { address: usdg, decimals: 6 },
);
const policySignature = await root.signTypedData({ ...POLICY_TYPED, message: { ...policy, validAfter: BigInt(policy.validAfter), validUntil: BigInt(policy.validUntil) } as never });
await write(W, account, AcctArt.abi, "grantSession", [g.agent, g.validAfter, g.validUntil, g.policyHash, g.calls, g.limits]);

// ── REST v1 in process (relay serves 31337 here) ──
const handler = createApi({
  relay: new CoordinationRelay({ chainIds: [31337] }),
  rateLimit: { anonymous: 1000 }, // one in-process demo client makes many calls per minute
  defaultChainId: 31337,
  chainIds: [31337],
  markets: () => [],
  escrow: async () => dep.BilateralEscrow,
  agreements: async () => ({
    engine: dep.AgreementEngine,
    factory: dep.SettlementFactory,
    registry: dep.SettlementRegistry,
    time: dep.TimeCondition,
    deadline: dep.DeadlineCondition,
    settlement: dep.SettlementCondition,
    attestation: dep.AttestationCondition,
    composite: dep.CompositeCondition,
    objection: dep.ObjectionCondition,
    priceTrigger: dep.PriceTriggerCondition,
  }),
  client: () => pub as never,
  receipt: async (_c, id) => {
    try {
      return { ok: true, receipt: await buildReceipt(pub as never, { escrow: dep.BilateralEscrow, engine: dep.AgreementEngine, fromBlock: BigInt(dep.deployBlock) }, id as Hex) };
    } catch (e) {
      if (e instanceof ReceiptError) return { ok: false, status: 404, error: e.message };
      throw e;
    }
  },
});
const sdkFor = (a: Acct, withWallet = false) =>
  new Blackout({
    baseUrl: "http://local",
    chainId: 31337,
    signer: { address: a.address, signTypedData: (x) => a.signTypedData(x as never) },
    coordinationKey: randomCoordinationKey(),
    ...(withWallet ? { walletClient: wallet(a) } : {}),
    publicClient: pub as never,
    fetch: handler,
  });
const agentSdk = sdkFor(agent);
const S = sdkFor(seller, true);
const G = sdkFor(greedy);
for (const s of [agentSdk, S, G]) await s.keys.register();

// ── MCP server <-> client over a real MCP transport ──
const server = createBlackoutMcp({
  sdk: agentSdk,
  agent,
  agentWallet: wallet(agent),
  publicClient: pub as never,
  coordinationKey: randomCoordinationKey(),
  account,
  policy,
  policySignature,
  usd: { address: usdg, decimals: 6 },
  now: () => Math.floor(Date.now() / 1000),
});
const [ct, st] = InMemoryTransport.createLinkedPair();
await server.connect(st);
const mcp = new Client({ name: "demo-agent", version: "0" });
await mcp.connect(ct);
const tools = (await mcp.listTools()).tools;
console.log(`MCP: ${tools.length} tools (${tools.filter((t) => t.annotations?.readOnlyHint).length} read-only)`);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await mcp.callTool({ name, arguments: args })) as { structuredContent?: Record<string, any>; isError?: boolean };
  return { ...(r.structuredContent ?? {}), isError: !!r.isError } as Record<string, any>;
};
const must = (c: boolean, m: string) => {
  if (!c) throw new Error(`demo check failed: ${m}`);
};

const pol = await call("blackout_get_agent_policy");
console.log(`policy on chain matches: ${pol.onchain.matches}, remaining ${pol.onchain.remainingPerCallUsd}/${pol.onchain.remainingDailyUsd} USDG`);
must(pol.onchain.matches, "policy hash");

const over = await call("blackout_create_rfq", { market: nvda, side: "BUY", size: "2", limitPrice: "1200", invitees: [seller.address] });
console.log(`RFQ limit 1200 > cap 1000: ${over.error} (${over.decision?.step})`);
must(over.error === "POLICY_DENIED", "over cap");

const dry = await call("blackout_create_rfq", { market: nvda, side: "BUY", size: "2", limitPrice: "900", invitees: [seller.address, greedy.address], dryRun: true });
console.log(`dry run: ${dry.risk}`);
const rfq = await call("blackout_create_rfq", { market: nvda, side: "BUY", size: "2", limitPrice: "900", invitees: [seller.address, greedy.address], idempotencyKey: "rfq-1" });
const again = await call("blackout_create_rfq", { market: nvda, side: "BUY", size: "2", limitPrice: "900", invitees: [seller.address, greedy.address], idempotencyKey: "rfq-1" });
console.log(`RFQ ${rfq.rfqId.slice(0, 12)}… ${rfq.status}; same idempotencyKey -> same id: ${again.rfqId === rfq.rfqId} (replay ${again.idempotentReplay})`);
must(again.rfqId === rfq.rfqId, "idempotency");
const rfqId = rfq.rfqId as Hex;

// counterparties quote; both settle the maker side to the AgentAccount named in the RFQ note
const settleBy = Number((await pub.getBlock()).timestamp) + 1800;
const inv = await S.rfq.openInvitation(rfqId);
const settleTo = inv.body.note?.replace("settle-to:", "") as Address;
await S.rfq.quote(rfqId, 850n * 10n ** 6n, { settleBy, makerSettlesFrom: settleTo });
await G.rfq.quote(rfqId, 990n * 10n ** 6n, { settleBy, makerSettlesFrom: settleTo });

// negotiation: the agent counters the over-limit quote privately, the counterparty revises down to it
const q0 = await call("blackout_get_quotes", { rfqId });
const high = q0.quotes.find((x: any) => !x.acceptable);
const ctr = await call("blackout_counter_quote", { rfqId, quoteId: high.quoteId, price: "880", note: "meet 880" });
must(ctr.status === "NEGOTIATING", `counter: ${ctr.message}`);
const [seen] = await G.rfq.getCounters(rfqId);
console.log(`counter -> ${ctr.status}; quoter decrypts ${Number(seen!.body.payAmount) / 1e6} USDG ("${seen!.body.note}")`);
const rev = await G.rfq.revise(rfqId, high.quoteId as Hex, BigInt(seen!.body.payAmount), { settleBy, makerSettlesFrom: settleTo });
console.log(`revised ${high.quoteId.slice(0, 10)}… -> ${rev.quoteId.slice(0, 10)}…`);

const q = await call("blackout_get_quotes", { rfqId });
for (const x of q.quotes) console.log(`  quote ${Number(x.payAmount) / 1e6} USDG from ${x.from.slice(0, 8)}… acceptable=${x.acceptable} ${x.problems.join("; ")}`);
const bad = q.quotes.find((x: any) => !x.acceptable);
const good = q.quotes.filter((x: any) => x.acceptable).sort((x: any, y: any) => Number(BigInt(x.payAmount) - BigInt(y.payAmount)))[0];
must(bad?.replaced && good && good.payAmount === "850000000", "replaced quote refused, best live quote chosen");
const rej = await call("blackout_accept_quote", { rfqId, quoteId: bad.quoteId });
console.log(`accept over-limit quote: ${rej.error}`);
must(rej.error === "QUOTE_REJECTED", "bad quote refused");
const acc = await call("blackout_accept_quote", { rfqId, quoteId: good.quoteId, idempotencyKey: "acc-1" });
console.log(`accepted: ${acc.status} — ${acc.risk}`);

// counterparty opens the escrow deal with the accepted terms, links it, funds its side
const terms = acc.terms as EscrowTerms;
const tuple = { ...terms, payAmount: BigInt(terms.payAmount), deliverAmount: BigInt(terms.deliverAmount), deadline: BigInt(terms.deadline) };
const { result: settlementId } = (await write(wallet(seller), dep.BilateralEscrow, escrowAbi, "create", [tuple])) as { result: Hex };
await S.rfq.linkSettlement(rfqId, settlementId);
await S.settlement.execute(await S.settlement.prepareFund(settlementId, terms), { confirm: true });
console.log(`seller opened + funded ${settlementId.slice(0, 12)}… -> ${(await S.settlement.get(settlementId)).status}`);

const fdry = await call("blackout_fund_settlement", { rfqId, dryRun: true });
console.log(`fund dry run via ${fdry.via}: ${fdry.plan.join(", ")}`);
const usdBefore = await pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [account] });
const f = await call("blackout_fund_settlement", { rfqId, idempotencyKey: "fund-1" });
must(!f.isError, `fund: ${f.message}`);
const f2 = await call("blackout_fund_settlement", { rfqId, idempotencyKey: "fund-1" });
console.log(`agent funded (${f.hashes.length} session txs) -> ${f.status}; replay sends nothing: ${f2.idempotentReplay && f2.hashes[0] === f.hashes[0]}`);
const gas = await Promise.all(f.hashes.map(async (h: Hex) => (await wait(h)).gasUsed));
const nv = await pub.readContract({ address: nvda, abi: erc20Abi, functionName: "balanceOf", args: [account] });
const usdAfter = await pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [account] });
console.log(`AgentAccount: +${Number(nv) / 1e18} NVDA, -${Number(usdBefore - usdAfter) / 1e6} USDG; agent key USDG ${await pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [agent.address] })}`);
console.log(`gas executeAsSession: ${gas.join(" / ")}`);
must(f.status === "CLOSED" && nv === 2n * 10n ** 18n, "settled");

const pol2 = await call("blackout_get_agent_policy");
console.log(`remaining today ${pol2.onchain.remainingDailyUsd} USDG (spent ${pol2.spentTodayUsd})`);
const rc = await call("blackout_get_receipt", { settlementId });
console.log(`receipt: ${rc.receipt.settlementId === settlementId ? "ok" : "MISMATCH"}`);
// programmable agreement from a template, locked from the AgentAccount via the session key
const arbiter = privateKeyToAccount(generatePrivateKey());
const payee = privateKeyToAccount(generatePrivateKey());
await wait(await W.sendTransaction({ to: arbiter.address, value: 10n ** 17n }));
const tpl = await call("blackout_agreement_templates");
console.log(`agreement templates: ${tpl.templates.map((t: any) => t.id).join(", ")}`);
const adry = await call("blackout_create_agreement", { template: "arbiter_escrow", params: { arbiter: arbiter.address }, payee: payee.address, amount: "50", expiresInHours: 24, dryRun: true });
must(!adry.isError, `agreement dry run: ${adry.message}`);
console.log(`agreement dry run: ${adry.risk}`);
const ag = await call("blackout_create_agreement", { template: "arbiter_escrow", params: { arbiter: arbiter.address }, payee: payee.address, amount: "50", expiresInHours: 24, idempotencyKey: "agr-1" });
must(!ag.isError, `create agreement: ${ag.message}`);
const st1 = await call("blackout_get_agreement", { agreementId: ag.agreementId });
console.log(`agreement ${ag.agreementId.slice(0, 12)}… ${st1.registryStatus}, met=${st1.conditionsMet}`);
const A = new Blackout({ baseUrl: "http://x", chainId: 31337, signer: { address: arbiter.address, signTypedData: (x) => arbiter.signTypedData(x as never) }, walletClient: wallet(arbiter), publicClient: pub, fetch: handler });
await A.settlement.execute(await A.agreements.prepareAttest(ag.agreementId), { confirm: true });
await A.settlement.execute(await A.agreements.prepareFinalize(ag.agreementId, ag.agreement), { confirm: true });
const st2 = await call("blackout_get_agreement", { agreementId: ag.agreementId });
const paid = await pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [payee.address] });
console.log(`arbiter attested + finalized -> ${st2.registryStatus}; payee received ${Number(paid) / 1e6} USDG`);
must(st2.registryStatus === "Settled" && paid === 50n * 10n ** 6n, "agreement paid");

const nv1 = await call("blackout_finalize_settlement");
console.log(`finalize_settlement: ${nv1.error} — ${nv1.message}`);
console.log("mcp demo ok");
await mcp.close();
