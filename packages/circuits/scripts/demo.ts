/**
 * M4b proof circuits against a live chain:
 *   shielded deposit (100 + 40) -> funding proof ">= 120" (total stays private) -> registry + FundingCondition
 *   mock-issuer credential -> eligibility proof (level hidden) -> registry + ProofCondition
 *   principal-signed agent policy -> authorization proof (limits hidden) -> registry + ProofCondition
 *   M4c: hidden buy limit -> price-limit proof for an oracle answer -> bound to a fresh round -> PriceLimitCondition
 * and the negatives: a funding proof over an invented tree is refused onchain; a round above the limit cannot bind.
 *
 *   RPC_URL=http://127.0.0.1:8545 DEMO_PRIVATE_KEY=0x… pnpm --filter @blackout/circuits demo
 *
 * Reads contracts/deployments/shielded-chain-<id>.json. Refuses mainnet. Keys are random, process-local.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addressOf,
  CommitmentTree,
  initHash,
  noteCommitment,
  ownerOf,
  planTransact,
  randomField,
  randomShieldedKeys,
  SHIELDED_VAULT_ABI,
  ShieldedWallet,
  TransactProver,
  type CompiledCircuit,
  type ShieldedKeys,
} from "@blackout/shielded";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  actionHash,
  CircuitProver,
  contextOf,
  credentialType,
  grantPolicy,
  issueCredential,
  planAuthorization,
  planEligibility,
  planFunding,
  planPriceLimit,
  randomSigner,
  type CircuitPlan,
} from "../src";

const MAINNET = 4663;
const here = dirname(fileURLToPath(import.meta.url));
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const pk = process.env.DEMO_PRIVATE_KEY as Hex | undefined;
if (!pk) throw new Error("set DEMO_PRIVATE_KEY (test key only)");
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
if (chainId === MAINNET) throw new Error("demo refuses mainnet");
const dep = JSON.parse(
  readFileSync(resolve(here, `../../../contracts/deployments/shielded-chain-${chainId}.json`), "utf8"),
) as Record<string, Address>;
const account = privateKeyToAccount(pk);
const wallet = createWalletClient({
  account,
  transport: http(rpc),
  chain: {
    id: chainId,
    name: "demo",
    nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  },
});
const vault = dep.ShieldedVault!;
const token = dep.testToken!;
if (!dep.FundingCondition) throw new Error("deployment has no M4b contracts; redeploy DeployShielded");
const U = 10n ** 6n;
const asset = BigInt(token);
const load = (n: string) =>
  JSON.parse(readFileSync(resolve(here, `../artifacts/${n}.json`), "utf8")) as CompiledCircuit;
const loadTransact = () =>
  JSON.parse(readFileSync(resolve(here, "../../shielded/artifacts/transact.json"), "utf8")) as CompiledCircuit;

const REGISTRY_ABI = parseAbi([
  "function submit(bytes32,bytes,bytes32[],bytes32,uint64) returns (bytes32)",
  "function proofIdOf(bytes32,bytes32) pure returns (bytes32)",
  "function isValid(bytes32) view returns (bool)",
  "error InvalidProof()",
]);
const FCOND_ABI = parseAbi([
  "function bind(bytes32[]) returns (bytes32)",
  "function isMet(bytes32,bytes) view returns (bool)",
]);
const T = {
  funding: keccak256(stringToHex("blackout.proof.funding.v2")),
  authorization: keccak256(stringToHex("blackout.proof.agent-authorization.v1")),
  eligibility: keccak256(stringToHex("blackout.proof.eligibility.v1")),
  price_limit: keccak256(stringToHex("blackout.proof.price-limit.v1")),
};

async function send(address: Address, abi: readonly unknown[], functionName: string, args: unknown[]) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, chain: wallet.chain, account } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
  return r;
}

async function proveAndSubmit(name: keyof typeof T, plan: CircuitPlan) {
  const prover = await CircuitProver.create(load(name));
  const t0 = performance.now();
  const { proof, publicInputs } = await prover.prove(plan);
  const ms = Math.round(performance.now() - t0);
  await prover.destroy();
  const r = await send(dep.ProofRegistry!, REGISTRY_ABI, "submit", [T[name], proof, publicInputs, `0x${"0".repeat(64)}`, 0n]);
  console.log(`${name.padEnd(13)} proof ${ms} ms · submit gas ${r.gasUsed} · tx ${r.transactionHash}`);
  return { proof, publicInputs };
}

const isMetProof = (type: Hex, pi: Hex[]) =>
  pub.readContract({
    address: dep.ProofCondition!,
    abi: parseAbi(["function isMet(bytes32,bytes) view returns (bool)"]),
    functionName: "isMet",
    args: [`0x${"0".repeat(64)}`, encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [type, keccak256(`0x${pi.map((x) => x.slice(2)).join("")}`)])],
  });

console.log(`chain ${chainId} · vault ${vault} · registry ${dep.ProofRegistry}\n`);
await initHash();
const deal = keccak256(stringToHex(`blackout.demo.deal.${Date.now()}`)); // e.g. the M2 RFQ terms hash
const context = contextOf(deal);

// ── 1 funding ──
const alice: ShieldedKeys = randomShieldedKeys();
await send(token, parseAbi(["function mint(address,uint256)"]), "mint", [account.address, 140n * U]);
await send(token, erc20Abi, "approve", [vault, 140n * U]);
async function sync(keys: ShieldedKeys) {
  const w = new ShieldedWallet(keys);
  const cs = await pub.getContractEvents({ address: vault, abi: SHIELDED_VAULT_ABI, eventName: "NewCommitment", fromBlock: 0n });
  w.ingestCommitments(
    cs.map((l) => ({ commitment: l.args.commitment!, index: Number(l.args.index!), encryptedOutput: l.args.encryptedOutput! })),
  );
  return w;
}
{
  const w = await sync(alice);
  const plan = planTransact({
    keys: alice,
    tree: w.tree,
    token,
    inputs: [],
    outputs: [
      { to: addressOf(alice), amount: 100n * U },
      { to: addressOf(alice), amount: 40n * U },
    ],
    extAmount: 140n * U,
    chainId,
    vault,
  });
  const tp = await TransactProver.create(loadTransact());
  const { args } = await tp.prove(plan);
  await tp.destroy();
  await send(vault, SHIELDED_VAULT_ABI, "transact", [args, plan.ext]);
  console.log("deposit       140 tUSD shielded as two notes (100 + 40)");
}
const aw = await sync(alice);
const notes = aw.unspent(asset).map((n) => ({ ...n, spendSecret: alice.spendSecret }));
const funding = await proveAndSubmit("funding", planFunding({ tree: aw.tree, asset, threshold: 120n * U, context, notes }));
await send(dep.FundingCondition, FCOND_ABI, "bind", [funding.publicInputs]);
const fParams = encodeAbiParameters(
  [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
  [funding.publicInputs[1]!, funding.publicInputs[2]!, funding.publicInputs[3]!] as [Hex, Hex, Hex],
);
const fMet = await pub.readContract({ address: dep.FundingCondition, abi: FCOND_ABI, functionName: "isMet", args: [`0x${"0".repeat(64)}`, fParams] });
console.log(`  FundingCondition(asset, >= 120, deal) met: ${fMet} · public inputs reveal the threshold, not the 140 total`);
try {
  planFunding({ tree: aw.tree, asset, threshold: 200n * U, context, notes });
  throw new Error("should refuse");
} catch (e) {
  console.log(`  >= 200 refused by the prover: ${(e as Error).message}`);
}

// negative: a proof over an invented tree (fake 1,000,000 note) is refused onchain by FundingVerifier
{
  const fake = new CommitmentTree();
  const s = randomField();
  const n = { asset, amount: 1_000_000n * U, owner: ownerOf(s), blinding: randomField() };
  fake.insertPair(noteCommitment(n.asset, n.amount, n.owner, n.blinding), 0n);
  const plan = planFunding({ tree: fake, asset, threshold: 1_000_000n * U, context, notes: [{ note: n, leafIndex: 0, spendSecret: s }] });
  const prover = await CircuitProver.create(load("funding"));
  const { proof, publicInputs } = await prover.prove(plan);
  console.log(`  invented-tree proof valid offchain: ${await prover.verify(proof, publicInputs)}`);
  await prover.destroy();
  try {
    await pub.simulateContract({ address: dep.ProofRegistry!, abi: REGISTRY_ABI, functionName: "submit", args: [T.funding, proof, publicInputs, `0x${"0".repeat(64)}`, 0n], account });
    throw new Error("invented tree accepted");
  } catch (e) {
    const m = (e as Error).message;
    if (!m.includes("InvalidProof")) throw e;
    console.log("  onchain: REFUSED (InvalidProof, root unknown to the vault)");
  }
}

// ── 2 eligibility (mock issuer) ──
const issuer = randomSigner();
const credType = credentialType("blackout.dev.credential.accredited.v1");
const issued = issueCredential(issuer, { subject: alice.owner, credType, level: 3n, expiry: 2_000_000_000n, salt: randomField() });
const elig = await proveAndSubmit(
  "eligibility",
  planEligibility(issued, alice.spendSecret, { minLevel: 2n, validUntil: 1_900_000_000n, context }),
);
console.log(`  ProofCondition(eligibility statement) met: ${await isMetProof(T.eligibility, elig.publicInputs)} · level 3 stays private`);

// ── 3 agent authorization ──
const principal = randomSigner();
const agent = BigInt(account.address);
const grant = grantPolicy(principal, { agent, asset, maxAmount: 500n * U, expiry: 2_000_000_000n, salt: randomField() });
const action = { asset, amount: 250n * U, deadline: 1_900_000_000n, context };
const auth = await proveAndSubmit("authorization", planAuthorization(grant, action));
console.log(
  `  ProofCondition(authorization statement) met: ${await isMetProof(T.authorization, auth.publicInputs)} · action ${actionHash(action).toString(16).slice(0, 10)}… within a private 500 limit`,
);
try {
  planAuthorization(grant, { ...action, amount: 600n * U });
} catch (e) {
  console.log(`  600 refused by the prover: ${(e as Error).message}`);
}

// ── 4 private price limit (M4c) ──
if (dep.PriceLimitCondition && dep.testPriceFeed && dep.testPriceFeed !== "0x0000000000000000000000000000000000000000") {
  const FEED_ABI = parseAbi(["function push(int256) returns (uint80)", "function latestRound() view returns (uint80)"]);
  const LCOND_ABI = parseAbi([
    "function bind(bytes32[],address,uint80,uint32) returns (bytes32)",
    "function isMet(bytes32,bytes) view returns (bool)",
    "error PriceMismatch()",
  ]);
  const feed = dep.testPriceFeed;
  const E8 = 10n ** 8n;
  const price = 185n * E8;
  const maxAge = 300;
  const lim = await proveAndSubmit("price_limit", planPriceLimit({ side: 0, limit: 190n * E8, context, salt: randomField() }, price));
  const pi = lim.publicInputs as Hex[];
  const params = encodeAbiParameters(
    [{ type: "address" }, { type: "bytes32" }, { type: "uint8" }, { type: "bytes32" }, { type: "uint32" }],
    [feed, pi[0]!, 0, pi[3]!, maxAge],
  );
  const met = () => pub.readContract({ address: dep.PriceLimitCondition!, abi: LCOND_ABI, functionName: "isMet", args: [`0x${"0".repeat(64)}`, params] });
  await send(feed, FEED_ABI, "push", [200n * E8]);
  const high = await pub.readContract({ address: feed, abi: FEED_ABI, functionName: "latestRound" });
  try {
    await pub.simulateContract({ address: dep.PriceLimitCondition, abi: LCOND_ABI, functionName: "bind", args: [pi, feed, high, maxAge], account });
    throw new Error("bound to a round that does not match the proven price");
  } catch (e) {
    if (!(e as Error).message.includes("PriceMismatch")) throw e;
    console.log("  oracle 200.00: bind REFUSED (PriceMismatch)");
  }
  await send(feed, FEED_ABI, "push", [price]);
  const round = await pub.readContract({ address: feed, abi: FEED_ABI, functionName: "latestRound" });
  console.log(`  before bind met: ${await met()}`);
  const r = await send(dep.PriceLimitCondition, LCOND_ABI, "bind", [pi, feed, round, maxAge]);
  console.log(`  oracle 185.00 bound (gas ${r.gasUsed}) · PriceLimitCondition met: ${await met()} · the 190 limit stays private`);
} else {
  console.log("price_limit   skipped: deployment has no PriceLimitCondition / testPriceFeed");
}
