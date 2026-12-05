/**
 * Local e2e for BLACKOUT × zkPass (docs/ZKPASS_INTEGRATION.md) on anvil, through the real REST handler + SDK:
 *   settlement: agreement with ZkPassProofCondition -> finalize refused without proof -> verify + register via API ->
 *               requirements VERIFIED -> finalize succeeds; a proof for another wallet is refused (REQUIRED).
 *   agent:      AgentProofGate owns an AgentAccount -> bad proof refused by the API -> valid proof -> prepared
 *               grantSessionWithProof -> session active -> agent within cap ok, over cap reverts -> proof replay reverts.
 * The zkPass allocator/validator are local test keys (DeployZkPass ZKPASS_ALLOCATOR override; mainnet refuses it).
 * Needs chain-31337.json (DeployT1) + zkpass-chain-31337.json (DeployZkPass) and DEMO_PRIVATE_KEY (factory owner).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi, type ZkPassConfig } from "@blackout/api";
import { CoordinationRelay } from "@blackout/private-rfq";
import { AGREEMENT_ENGINE_ABI, idToBytes32, type TransgateResult } from "@blackout/proofs";
import {
  type Abi,
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  keccak256,
  parseAbi,
  stringToHex,
  toFunctionSelector,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Blackout } from "../src";

const here = dirname(fileURLToPath(import.meta.url));
const contracts = resolve(here, "../../../contracts");
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const chain = { id: 31337, name: "anvil", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pub = createPublicClient({ chain, transport: http(rpc) });
if ((await pub.getChainId()) !== 31337) throw new Error("local e2e only");
const dep = JSON.parse(readFileSync(resolve(contracts, "deployments/chain-31337.json"), "utf8"));
const zk = JSON.parse(readFileSync(resolve(contracts, "deployments/zkpass-chain-31337.json"), "utf8"));
const art = (f: string, c: string) => {
  const j = JSON.parse(readFileSync(resolve(contracts, `out/${f}/${c}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};
const root = privateKeyToAccount(process.env.DEMO_PRIVATE_KEY as Hex);
const wallet = (a: ReturnType<typeof privateKeyToAccount>) => createWalletClient({ account: a, chain, transport: http(rpc) });
const W = wallet(root);
const wait = async (hash: Hex) => pub.waitForTransactionReceipt({ hash });
const ok = (c: unknown, m: string) => {
  if (!c) throw new Error(`zkpass e2e failed: ${m}`);
  console.log(`  ✓ ${m}`);
};
const reverts = async (p: Promise<unknown>, m: string) => {
  try {
    await p;
  } catch {
    console.log(`  ✓ ${m}`);
    return;
  }
  throw new Error(`zkpass e2e failed: expected revert: ${m}`);
};

// local zkPass keys (allocator must match the deployed ZkPassVerifier)
const alloc = privateKeyToAccount((process.env.ZKPASS_TEST_ALLOCATOR_KEY ?? keccak256(stringToHex("blackout.e2e.zkpass.allocator"))) as Hex);
if (getAddress(zk.zkPassAllocator) !== alloc.address) throw new Error("deploy DeployZkPass with ZKPASS_ALLOCATOR = the e2e allocator");
const validator = privateKeyToAccount(keccak256(stringToHex("blackout.e2e.zkpass.validator")));
let n = 0;
const SCHEMA = "blackout-proof-of-assets-v1";
const AGENT_SCHEMA = "blackout-verified-account-v1";
async function transgate(schemaId: string, recipient: Address): Promise<TransgateResult> {
  const taskId = `e2e-task-${Date.now()}-${++n}`.slice(0, 32);
  const t = idToBytes32(taskId);
  const s = idToBytes32(schemaId);
  const uHash = keccak256(stringToHex(`user-${n}`));
  const publicFieldsHash = keccak256(stringToHex("1"));
  const allocatorSignature = await alloc.signMessage({
    message: { raw: keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "address" }], [t, s, validator.address])) },
  });
  const validatorSignature = await validator.signMessage({
    message: {
      raw: keccak256(
        encodeAbiParameters(
          [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }],
          [t, s, uHash, publicFieldsHash, recipient],
        ),
      ),
    },
  });
  return { taskId, allocatorAddress: alloc.address, uHash, publicFieldsHash, recipient, validatorAddress: validator.address, allocatorSignature, validatorSignature, publicFields: ["balance=SECRET-777"] };
}

const zkpass: ZkPassConfig = {
  appId: "local-e2e",
  schemas: [
    { schemaId: SCHEMA, label: "Proof of Assets", predicate: "balance >= 10000 USD", use: "settlement" },
    { schemaId: AGENT_SCHEMA, label: "Verified Account", predicate: "account verified", use: "agent" },
  ],
  deployment: async () => ({ chainId: 31337, verifier: zk.ZkPassVerifier, registry: zk.ExternalProofRegistry, condition: zk.ZkPassProofCondition, allocator: zk.zkPassAllocator, conditionListed: zk.conditionListed }),
};
const handler = createApi({
  relay: new CoordinationRelay({ chainIds: [31337] }),
  defaultChainId: 31337,
  chainIds: [31337],
  markets: () => [],
  escrow: async () => dep.BilateralEscrow,
  client: () => pub as never,
  receipt: async () => ({ ok: false, status: 404, error: "n/a" }),
  rateLimit: { anonymous: 0 },
  zkpass,
});
const bk = new Blackout({ baseUrl: "http://e2e", chainId: 31337, fetch: handler });
const send = async (from: ReturnType<typeof privateKeyToAccount>, tx: { to: Address; data: Hex }) => wait(await wallet(from).sendTransaction({ to: tx.to, data: tx.data }));

const Tok = art("MockToken.sol", "MockToken");
const usdg = (await wait(await W.deployContract({ ...Tok, args: ["Test USDG", "USDG", 6] }))).contractAddress!;
await wait(await W.writeContract({ address: dep.SettlementFactory, abi: parseAbi(["function setAsset(address,bool)"]), functionName: "setAsset", args: [usdg, true] }));
const fresh = () => privateKeyToAccount(generatePrivateKey());
const [payer, payee, principal, agent] = [fresh(), fresh(), fresh(), fresh()];
for (const a of [payer, payee, principal, agent]) await wait(await W.sendTransaction({ to: a.address, value: 10n ** 18n }));
await wait(await W.writeContract({ address: usdg, abi: Tok.abi, functionName: "mint", args: [payer.address, 60_000n * 10n ** 6n] }));

console.log("status");
const st = (await bk.proofs.providers()).providers[0] as { modules: Record<string, string> };
ok(st.modules.onchainVerifier === "LIVE" && st.modules.proofGatedSettlement === "LIVE", "providers report LIVE on this chain");

console.log("proof-gated settlement");
const block = await pub.getBlock();
const agreement = {
  payer: payer.address,
  payee: payee.address,
  asset: usdg,
  amount: 50_000n * 10n ** 6n,
  deadline: block.timestamp + 86_400n,
  salt: keccak256(stringToHex(`zk-${Date.now()}`)),
  conditions: [{ module: zk.ZkPassProofCondition as Address, params: encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint64" }], [idToBytes32(SCHEMA), payee.address, 3600n]) }],
};
await wait(await wallet(payer).writeContract({ address: usdg, abi: erc20Abi, functionName: "approve", args: [dep.AgreementEngine, agreement.amount] }));
const created = await wait(await wallet(payer).writeContract({ address: dep.AgreementEngine, abi: AGREEMENT_ENGINE_ABI, functionName: "create", args: [agreement] }));
const id = (await pub.readContract({ address: dep.AgreementEngine, abi: AGREEMENT_ENGINE_ABI, functionName: "hashAgreement", args: [agreement] })) as Hex;
const sid = created.logs.find((l) => l.topics[0] && l.address.toLowerCase() === dep.SettlementFactory.toLowerCase())?.topics[1] as Hex;
ok(!!sid && !!id, `agreement created ${sid.slice(0, 10)}`);
const asJson = { ...agreement, amount: agreement.amount.toString(), deadline: Number(agreement.deadline) };
let req = await bk.proofs.settlementRequirements(sid, asJson as never);
ok(req.requirements.length === 1 && req.requirements[0]!.status === "REQUIRED" && !req.met, "requirement REQUIRED before proof");
await reverts(wallet(payee).writeContract({ address: dep.AgreementEngine, abi: AGREEMENT_ENGINE_ABI, functionName: "finalize", args: [sid, agreement] }), "finalize refused without proof");

const stranger = fresh().address;
const wrong = await bk.proofs.zkpass.verify({ schemaId: SCHEMA, recipient: payee.address, result: await transgate(SCHEMA, stranger), binding: sid });
ok(!wrong.receipt.result && wrong.reason === "wrong recipient" && !wrong.registerTx, "proof for another wallet rejected, no register tx");

const good = await transgate(SCHEMA, payee.address);
const v = await bk.proofs.zkpass.verify({ schemaId: SCHEMA, recipient: payee.address, result: good, binding: sid });
ok(v.receipt.result && v.receipt.rawValue === null && !JSON.stringify(v).includes("SECRET-777"), "valid proof verified, raw value never returned");
await send(payee, v.registerTx!);
req = await bk.proofs.settlementRequirements(sid, asJson as never);
ok(req.met && req.requirements[0]!.status === "VERIFIED", "requirement VERIFIED after on-chain registration");
const fin = await wait(await wallet(payee).writeContract({ address: dep.AgreementEngine, abi: AGREEMENT_ENGINE_ABI, functionName: "finalize", args: [sid, agreement] }));
const paid = await pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [payee.address] });
ok(fin.status === "success" && paid === agreement.amount, "settlement finalized, payee paid 50,000 USDG");
const rid = (await pub.readContract({ address: zk.ExternalProofRegistry, abi: parseAbi(["function receiptIdOf(bytes32,bytes32) pure returns (bytes32)"]), functionName: "receiptIdOf", args: [sid, idToBytes32(SCHEMA)] })) as Hex;
const rec = await bk.proofs.get(rid, 3600);
ok(rec.subject === payee.address && rec.state === "Fresh" && rec.rawValue === null, "receipt readable via GET /proofs/:id");
await reverts(send(payee, v.registerTx!), "same proof cannot be registered again (replay)");
// stale: a second agreement whose proof is registered, then the clock passes maxAge
const a2 = { ...agreement, salt: keccak256(stringToHex(`zk2-${Date.now()}`)) };
await wait(await wallet(payer).writeContract({ address: usdg, abi: erc20Abi, functionName: "approve", args: [dep.AgreementEngine, a2.amount] }));
await W.writeContract({ address: usdg, abi: Tok.abi, functionName: "mint", args: [payer.address, a2.amount] }).then(wait);
await wait(await wallet(payer).writeContract({ address: usdg, abi: erc20Abi, functionName: "approve", args: [dep.AgreementEngine, a2.amount] }));
const c2 = await wait(await wallet(payer).writeContract({ address: dep.AgreementEngine, abi: AGREEMENT_ENGINE_ABI, functionName: "create", args: [a2] }));
const sid2 = c2.logs.find((l) => l.address.toLowerCase() === dep.SettlementFactory.toLowerCase())?.topics[1] as Hex;
const v2 = await bk.proofs.zkpass.verify({ schemaId: SCHEMA, recipient: payee.address, result: await transgate(SCHEMA, payee.address), binding: sid2 });
await send(payee, v2.registerTx!);
await pub.request({ method: "evm_increaseTime" as never, params: [3601] as never });
await pub.request({ method: "evm_mine" as never, params: [] as never });
const req2 = await bk.proofs.settlementRequirements(sid2, { ...a2, amount: a2.amount.toString(), deadline: Number(a2.deadline) } as never);
ok(!req2.met && req2.requirements[0]!.status === "REQUIRED", "proof older than maxAge (1 h) no longer satisfies the requirement");
await reverts(wallet(payee).writeContract({ address: dep.AgreementEngine, abi: AGREEMENT_ENGINE_ABI, functionName: "finalize", args: [sid2, a2] }), "finalize refused with an expired proof");

console.log("proof-gated agent authority");
const Gate = art("AgentProofGate.sol", "AgentProofGate");
const Acct = art("AgentAccount.sol", "AgentAccount");
const gate = (await wait(await wallet(principal).deployContract({ ...Gate, args: [zk.ExternalProofRegistry, principal.address, idToBytes32(AGENT_SCHEMA)] }))).contractAddress!;
const account = (await wait(await wallet(principal).deployContract({ ...Acct, args: [root.address, gate] }))).contractAddress!;
await wait(await wallet(principal).writeContract({ address: gate, abi: Gate.abi, functionName: "setAccount", args: [account] }));
await wait(await W.writeContract({ address: usdg, abi: Tok.abi, functionName: "mint", args: [account, 10_000n * 10n ** 6n] }));
const g = await bk.proofs.gate(gate);
ok(g.principal === principal.address && g.schemaId === AGENT_SCHEMA && g.account === getAddress(account), "GET /proof-gates/:gate reads the gate");
const sess = {
  from: principal.address,
  agent: agent.address,
  policyHash: keccak256(stringToHex("policy")),
  calls: [
    { target: usdg, selector: toFunctionSelector("approve(address,uint256)") },
    { target: dep.BilateralEscrow as Address, selector: toFunctionSelector("refund(bytes32,(address,address,address,uint256,address,uint256,uint64,bytes32,bytes32))") },
  ],
  limits: [{ token: usdg, perCall: (2_500n * 10n ** 6n).toString(), daily: (10_000n * 10n ** 6n).toString() }],
};
await bk.proofs
  .prepareSessionWithProof(gate, { ...sess, result: await transgate(AGENT_SCHEMA, fresh().address) })
  .then(() => {
    throw new Error("expected refusal");
  })
  .catch((e) => ok((e as { code?: string }).code === "PROOF_REJECTED", "proof for another wallet: session refused by API"));
await bk.proofs
  .prepareSessionWithProof(gate, { ...sess, from: agent.address, result: await transgate(AGENT_SCHEMA, principal.address) })
  .then(() => {
    throw new Error("expected refusal");
  })
  .catch((e) => ok((e as { code?: string }).code === "NOT_PRINCIPAL", "non-principal cannot request a session"));
const agentProof = await transgate(AGENT_SCHEMA, principal.address);
const tx = await bk.proofs.prepareSessionWithProof(gate, { ...sess, result: agentProof });
await send(principal, tx);
const approve = (amt: bigint) =>
  wallet(agent).writeContract({
    address: account,
    abi: parseAbi(["function executeAsSession(address,address,uint256,bytes) returns (bytes)"]),
    functionName: "executeAsSession",
    args: [agent.address, usdg, 0n, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [dep.BilateralEscrow, amt] })],
    gas: 300_000n,
  });
const r1 = await wait(await approve(2_000n * 10n ** 6n));
ok(r1.status === "success", "session granted by proof: agent approve 2,000 (within cap) succeeds");
const r2 = await wait(await approve(3_000n * 10n ** 6n));
ok(r2.status === "reverted", "agent approve 3,000 reverts: AgentAccount per-call cap still enforced");
await reverts(send(principal, tx), "same proof cannot unlock a second session (replay)");
console.log("zkpass e2e: ALL PASSED");
