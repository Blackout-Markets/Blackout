/**
 * M5a against a live chain: an agent trades through a scoped session on an AgentAccount, never holding the root key.
 *   root deploys AgentAccount -> signs policy -> grantSession derived from the same policy
 *   agent: offchain policy check -> approve + createAndFund as the session (seller fills, settles atomically)
 *   negatives: offchain denials are logged without strategy; onchain the account refuses over-cap, withdraw-to-self,
 *   and revoked sessions even when the offchain engine is bypassed.
 *
 *   forge build && RPC_URL=http://127.0.0.1:8545 DEMO_PRIVATE_KEY=0x… pnpm --filter @blackout/agent-policy demo
 *
 * Needs contracts/deployments/chain-31337.json (DeployT1) with the deployer as factory owner. Local only.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentPolicy } from "@blackout/schemas";
import {
  type Abi,
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  http,
  parseAbi,
  toFunctionSelector,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { POLICY_TYPED, evaluate, logEntry, policyHash, requestDigest, toSessionGrant, type ActionRequest } from "../src";

const here = dirname(fileURLToPath(import.meta.url));
const contracts = resolve(here, "../../../contracts");
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
if (chainId !== 31337) throw new Error(`local demo only (chain ${chainId})`);
const dep = JSON.parse(readFileSync(resolve(contracts, `deployments/chain-${chainId}.json`), "utf8"));
const art = (f: string, c: string) => {
  const j = JSON.parse(readFileSync(resolve(contracts, `out/${f}/${c}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};

const root = privateKeyToAccount(process.env.DEMO_PRIVATE_KEY as Hex);
const agentKey = privateKeyToAccount(generatePrivateKey());
const seller = privateKeyToAccount(generatePrivateKey());
const chain = { id: 31337, name: "anvil", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const wallet = (a: typeof root) => createWalletClient({ account: a, chain, transport: http(rpc) });
const W = wallet(root);
const fundEth = async (to: Address) =>
  pub.waitForTransactionReceipt({ hash: await W.sendTransaction({ to, value: 10n ** 18n }) });
const send = async (w: ReturnType<typeof wallet>, address: Address, abi: Abi, functionName: string, args: unknown[]) => {
  const { request } = await pub.simulateContract({ account: w.account, address, abi, functionName, args });
  const r = await pub.waitForTransactionReceipt({ hash: await w.writeContract(request) });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
  return r;
};
const deploy = async (a: { abi: Abi; bytecode: Hex }, args: unknown[]) => {
  const r = await pub.waitForTransactionReceipt({ hash: await W.deployContract({ ...a, args }) });
  return r.contractAddress!;
};

// ── setup: tokens, account ──
const Tok = art("MockToken.sol", "MockToken");
const Acct = art("AgentAccount.sol", "AgentAccount");
const escrowAbi = art("BilateralEscrow.sol", "BilateralEscrow").abi;
const factoryAbi = parseAbi(["function setAsset(address,bool)"]);
const usdg = await deploy(Tok, ["Test USDG", "USDG", 6]);
const nvda = await deploy(Tok, ["Test NVDA", "NVDA", 18]);
for (const t of [usdg, nvda]) await send(W, dep.SettlementFactory, factoryAbi, "setAsset", [t, true]);
const ENTRYPOINT_V09 = "0x433709009B8330FDa32311DF1C2AFA402eD8D009";
const acct = await deploy(Acct, [ENTRYPOINT_V09, root.address]);
await send(W, usdg, Tok.abi, "mint", [acct, 10_000n * 10n ** 6n]);
await send(W, nvda, Tok.abi, "mint", [seller.address, 100n * 10n ** 18n]);
await fundEth(agentKey.address);
await fundEth(seller.address);
await send(wallet(seller), nvda, erc20Abi, "approve", [dep.BilateralEscrow, 2n ** 255n]);
console.log(`AgentAccount ${acct} (root ${root.address}, agent ${agentKey.address})`);

// ── policy -> grant ──
const now = Number((await pub.getBlock()).timestamp);
const policy = AgentPolicy.parse({
  owner: root.address,
  agentKey: agentKey.address,
  validAfter: now - 60,
  validUntil: now + 3600,
  allowedMarkets: [nvda],
  allowedContracts: [dep.BilateralEscrow],
  allowedActions: ["FUND", "REFUND"],
  maxPerTradeUsd: "1000",
  maxDailyUsd: "1500",
  maxOpenIntents: 3,
  policyNonce: `0x${"0".repeat(63)}1`,
});
const sel = (s: string) => toFunctionSelector(s);
const g = toSessionGrant(
  policy,
  {
    FUND: [
      { target: usdg, selector: sel("approve(address,uint256)") },
      { target: dep.BilateralEscrow, selector: sel("createAndFund((address,address,address,uint256,address,uint256,uint64,bytes32))") },
    ],
    REFUND: [{ target: dep.BilateralEscrow, selector: sel("refund(bytes32,(address,address,address,uint256,address,uint256,uint64,bytes32))") }],
  },
  { address: usdg, decimals: 6 },
);
const policySig = await root.signTypedData({
  ...POLICY_TYPED,
  message: { ...policy, validAfter: BigInt(policy.validAfter), validUntil: BigInt(policy.validUntil) } as never,
});
const r0 = await send(W, acct, Acct.abi, "grantSession", [g.agent, g.validAfter, g.validUntil, g.policyHash, g.calls, g.limits]);
console.log(`grantSession: ${g.calls.length} calls, caps 1000/1500 USDG, policy ${policyHash(policy).slice(0, 18)}… (root sig ${policySig.slice(0, 12)}…) gas ${r0.gasUsed}`);

// ── offchain engine ──
const log: ReturnType<typeof logEntry>[] = [];
const ask = async (patch: Partial<ActionRequest>, spent = "0") => {
  const req: ActionRequest = {
    action: "FUND",
    agent: agentKey.address,
    market: nvda,
    contract: dep.BilateralEscrow,
    notionalUsd: "900",
    proofs: [],
    idempotencyKey: crypto.randomUUID(),
    at: Number((await pub.getBlock()).timestamp),
    ...patch,
  };
  const d = await evaluate(policy, req, await agentKey.signMessage({ message: { raw: requestDigest(req) } }), {
    spentTodayUsd: spent,
    openIntents: 0,
  });
  log.push(logEntry(req, d));
  return d;
};

// ── agent buys 5 NVDA for 900 USDG through the session ──
const A = wallet(agentKey);
const terms = {
  buyer: acct,
  seller: seller.address,
  payToken: usdg,
  payAmount: 900n * 10n ** 6n,
  deliverToken: nvda,
  deliverAmount: 5n * 10n ** 18n,
  deadline: BigInt(now + 1800),
  salt: `0x${"0".repeat(64)}` as Hex,
};
const asSession = (target: Address, data: Hex) => send(A, acct, Acct.abi, "executeAsSession", [agentKey.address, target, 0n, data]);
const d1 = await ask({});
console.log(`policy: FUND 900 -> ${d1.allowed ? "ALLOW" : d1.reason}`);
const ra = await asSession(usdg, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [dep.BilateralEscrow, terms.payAmount] }));
const sim = await pub.simulateContract({
  account: agentKey,
  address: acct,
  abi: Acct.abi,
  functionName: "executeAsSession",
  args: [agentKey.address, dep.BilateralEscrow, 0n, encodeFunctionData({ abi: escrowAbi, functionName: "createAndFund", args: [terms] })],
});
const rb = await pub.waitForTransactionReceipt({ hash: await A.writeContract(sim.request) });
const [id] = decodeAbiParameters([{ type: "bytes32" }], sim.result as Hex);
await send(wallet(seller), dep.BilateralEscrow, escrowAbi, "fund", [id, terms]);
const bal = await pub.readContract({ address: nvda, abi: erc20Abi, functionName: "balanceOf", args: [acct] });
console.log(`  session approve gas ${ra.gasUsed}, createAndFund gas ${rb.gasUsed}; seller filled -> account holds ${bal / 10n ** 18n} NVDA`);

// ── offchain denials ──
for (const [label, p, spent] of [
  ["unlisted market", { market: usdg }, "0"],
  ["second 900 today", {}, "900"],
  ["withdraw", { action: "WITHDRAW" as const }, "0"],
] as const) {
  const d = await ask(p, spent);
  console.log(`policy: ${label} -> ${d.allowed ? "ALLOW" : `DENY ${d.reason}`}`);
}

// ── onchain refusals (engine bypassed) ──
const refuse = async (label: string, target: Address, data: Hex) => {
  try {
    await pub.simulateContract({ account: agentKey, address: acct, abi: Acct.abi, functionName: "executeAsSession", args: [agentKey.address, target, 0n, data] });
    throw new Error(`${label}: NOT refused`);
  } catch (e) {
    const m = (e as Error).message;
    if (m.includes("NOT refused")) throw e;
    const name = m.match(/(OverPerCall|OverDaily|RecipientNotGranted|CallNotAllowed|SessionInactive)/)?.[1] ?? m.slice(0, 80);
    console.log(`  onchain ${label}: REFUSED (${name})`);
  }
};
const approve = (to: Address, amt: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [to, amt] });
await refuse("approve 1001 (per-call 1000)", usdg, approve(dep.BilateralEscrow, 1001n * 10n ** 6n));
await refuse("approve 700 (daily 1500, 900 used)", usdg, approve(dep.BilateralEscrow, 700n * 10n ** 6n));
await refuse("approve to agent itself", usdg, approve(agentKey.address, 1n));
await refuse("transfer to agent", usdg, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [agentKey.address, 1n] }));
await send(W, acct, Acct.abi, "revokeSession", [agentKey.address]);
await refuse("after revoke", usdg, approve(dep.BilateralEscrow, 1n));

console.log(`decision log (${log.length} entries, no market/amount):`);
for (const e of log) console.log(`  ${e.action.padEnd(8)} ${e.allowed ? "allow" : "deny "} ${e.reason ?? ""} policy ${e.policyHash.slice(0, 10)}…`);
