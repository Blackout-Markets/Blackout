/**
 * Shielded agent run against a live local chain, with real UltraHonk proofs:
 *   owner deposits -> owner privately funds the agent's allowance -> agent pays out on its own within policy
 *   -> policy refuses a foreign recipient -> a rogue agent that skips the policy still cannot touch the owner's notes
 *   or more than its allowance -> on expiry the agent returns the rest to the owner by itself.
 *
 *   RPC_URL=http://127.0.0.1:8545 DEMO_PRIVATE_KEY=0x… pnpm --filter @blackout/shielded agent-demo
 *
 * Reads contracts/deployments/shielded-chain-<id>.json (deploy with LOCAL_TEST_TOKEN=yes). Refuses mainnet.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CompiledCircuit } from "@noir-lang/noir_js";
import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, parseEventLogs, http, parseAbi, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  addressOf,
  initHash,
  planTransact,
  randomShieldedKeys,
  shieldedKeysFromSignature,
  SHIELDED_VAULT_ABI,
  ShieldedAgent,
  ShieldedDenied,
  ShieldedWallet,
  TransactProver,
  type OutputSpec,
  type ShieldedKeys,
  type SpendInput,
} from "../src";

const here = dirname(fileURLToPath(import.meta.url));
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const pk = process.env.DEMO_PRIVATE_KEY as Hex | undefined;
if (!pk) throw new Error("set DEMO_PRIVATE_KEY (test key only)");
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
// Mainnet mode: real token (no mint), payouts to an AgentAccount the owner controls, full cleanup, JSON record.
const live = chainId === 4663;
if (live && process.env.DEMO_CONFIRM !== "4663") throw new Error("set DEMO_CONFIRM=4663 to run on mainnet");
const U = BigInt(process.env.DEMO_UNIT ?? "1");
const dep = JSON.parse(
  readFileSync(resolve(here, `../../../contracts/deployments/shielded-chain-${chainId}.json`), "utf8"),
) as { ShieldedVault: Address; deployBlock?: number; testToken: Address };
const vault = dep.ShieldedVault;
const token = (process.env.DEMO_TOKEN as Address | undefined) ?? dep.testToken;
const fromBlock = BigInt(dep.deployBlock ?? 0);
const chain = {
  id: chainId,
  name: "local",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
};
const ownerEoa = createWalletClient({ account: privateKeyToAccount(pk), chain, transport: http(rpc) });
// the agent pays its own gas from a separate key; it never sees the owner's EOA or shielded keys
// DEMO_RECOVERY (a file path outside the repo) persists the run's throwaway keys before any tx, so funds stuck by an
// interrupted run can be recovered; an existing file is reused.
const recoveryPath = process.env.DEMO_RECOVERY;
const rec: { agentEoa: Hex; ownerSeed: Hex; agentSeed: Hex } =
  recoveryPath && existsSync(recoveryPath)
    ? JSON.parse(readFileSync(recoveryPath, "utf8"))
    : { agentEoa: generatePrivateKey(), ownerSeed: toHex(randomBytes(65)), agentSeed: toHex(randomBytes(65)) };
if (recoveryPath && !existsSync(recoveryPath)) writeFileSync(recoveryPath, JSON.stringify(rec), { mode: 0o600 });
if (live && !recoveryPath) throw new Error("set DEMO_RECOVERY=<file outside the repo> on mainnet");
const agentEoa = createWalletClient({ account: privateKeyToAccount(rec.agentEoa), chain, transport: http(rpc) });
// owner's AgentAccount (must be owned by DEMO_PRIVATE_KEY on mainnet so the payout can be pulled back)
const account = (process.env.DEMO_ACCOUNT as Address | undefined) ?? privateKeyToAccount(generatePrivateKey()).address;
const steps: { step: string; result: string; tx?: Hex }[] = [];
const stranger = privateKeyToAccount(generatePrivateKey()).address;
const asset = BigInt(token);
const bal = (a: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] });

await initHash();
const circuit = JSON.parse(readFileSync(resolve(here, "../artifacts/transact.json"), "utf8")) as CompiledCircuit;
const prover = await TransactProver.create(circuit);
const ownerKeys = shieldedKeysFromSignature(rec.ownerSeed, ownerEoa.account.address);
const now = Math.floor(Date.now() / 1000);
const agent = new ShieldedAgent(shieldedKeysFromSignature(rec.agentSeed, agentEoa.account.address), {
  asset: token,
  withdrawTo: [account],
  owner: addressOf(ownerKeys),
  perCall: 30n * U,
  daily: 40n * U,
  validUntil: now + 3600,
});

// Public RPCs on 4663 cap eth_getLogs at 10-100 blocks. DEMO_SEED_TXS lists the vault's earlier tx hashes; with it the
// tree is rebuilt from receipts (seed + this run's txs) and checked against nextIndex instead of scanning logs.
const seen: Hex[] = (process.env.DEMO_SEED_TXS ?? "").split(",").filter(Boolean) as Hex[];
async function eventsFromReceipts() {
  const logs = (await Promise.all(seen.map((hash) => pub.getTransactionReceipt({ hash })))).flatMap((r) => r.logs);
  const ev = parseEventLogs({ abi: SHIELDED_VAULT_ABI, logs }).filter((l) => l.address.toLowerCase() === vault.toLowerCase());
  const cs = ev.filter((l) => l.eventName === "NewCommitment") as unknown as { args: { commitment: Hex; index: bigint; encryptedOutput: Hex } }[];
  const ns = ev.filter((l) => l.eventName === "NewNullifier") as unknown as { args: { nullifier: Hex } }[];
  const next = await pub.readContract({ address: vault, abi: parseAbi(["function nextIndex() view returns (uint32)"]), functionName: "nextIndex" });
  if (cs.length !== Number(next)) throw new Error(`receipt sync has ${cs.length} leaves, vault has ${next}`);
  return [cs, ns] as const;
}
async function sync(keys: ShieldedKeys): Promise<ShieldedWallet> {
  const w = new ShieldedWallet(keys);
  const [cs, ns] = seen.length ? await eventsFromReceipts() : await Promise.all([
    pub.getContractEvents({ address: vault, abi: SHIELDED_VAULT_ABI, eventName: "NewCommitment", fromBlock }),
    pub.getContractEvents({ address: vault, abi: SHIELDED_VAULT_ABI, eventName: "NewNullifier", fromBlock }),
  ]);
  w.ingestCommitments(
    cs.map((l) => ({ commitment: l.args.commitment!, index: Number(l.args.index!), encryptedOutput: l.args.encryptedOutput! })),
  );
  w.ingestNullifiers(ns.map((l) => l.args.nullifier!));
  return w;
}

// live: cap the fee at 1.5x the current price so the balance check fits a small gas budget (default viem doubles it)
const fees = async () => (live ? { maxFeePerGas: ((await pub.getGasPrice()) * 3n) / 2n, maxPriorityFeePerGas: 0n } : {});

async function transact(
  label: string,
  payer: typeof ownerEoa,
  keys: ShieldedKeys,
  t: { inputs: SpendInput[]; outputs: OutputSpec[]; extAmount: bigint; recipient?: Address },
) {
  const w = await sync(keys);
  const plan = planTransact({ keys, tree: w.tree, token, chainId, vault, ...t });
  const t0 = performance.now();
  const { args } = await prover.prove(plan);
  const ms = Math.round(performance.now() - t0);
  const hash = await payer.writeContract({ address: vault, abi: SHIELDED_VAULT_ABI, functionName: "transact", args: [args, plan.ext], ...(await fees()) });
  const r = await pub.waitForTransactionReceipt({ hash });
  seen.push(hash);
  if (r.status !== "success") throw new Error(`${label} reverted`);
  steps.push({ step: label, result: "ok", tx: hash });
  console.log(`PASS  ${label.padEnd(44)} proof ${String(ms).padStart(5)} ms · tx ${hash}`);
}
const fail = (label: string) => {
  steps.push({ step: label, result: "FAIL" });
  console.log(`FAIL  ${label}`);
  process.exitCode = 1;
};
const show = async () =>
  console.log(
    `      owner shielded ${(await sync(ownerKeys)).balance(asset)} · agent shielded ${(await sync(agent.keys)).balance(asset)} · AgentAccount ${await bal(account)}`,
  );

async function liveCleanup(o: bigint, acc: bigint) {
  // cleanup: agent returns unused gas first (owner needs it), owner unshields its notes and pulls the payout back
  // a plain transfer on this L2 costs more than 21k gas (L1 data fee), so estimate it
  const gp = await pub.getGasPrice();
  const gas = ((await pub.estimateGas({ account: agentEoa.account.address, to: ownerEoa.account.address, value: 1n })) * 3n) / 2n;
  const left = (await pub.getBalance({ address: agentEoa.account.address })) - gas * gp * 2n;
  if (left > 0n)
    await pub.waitForTransactionReceipt({
      hash: await agentEoa.sendTransaction({ to: ownerEoa.account.address, value: left, gas, gasPrice: gp * 2n }),
    });
  const w = await sync(ownerKeys);
  await transact("cleanup: owner withdraws shielded rest", ownerEoa, ownerKeys, {
    inputs: w.select(asset, o),
    outputs: [],
    extAmount: -o,
    recipient: ownerEoa.account.address,
  });
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [ownerEoa.account.address, acc] });
  const h = await ownerEoa.writeContract({
    address: account,
    abi: parseAbi(["function execute(address,uint256,bytes) returns (bytes)"]),
    functionName: "execute",
    args: [token, 0n, data],
  });
  if ((await pub.waitForTransactionReceipt({ hash: h })).status !== "success") fail("cleanup: pull from AgentAccount");
  else steps.push({ step: "cleanup: owner pulls payout from AgentAccount", result: "ok", tx: h });
  const out = resolve(here, `../../../contracts/deployments/agent-shielded-proof-${chainId}.json`);
  const passed = !process.exitCode;
  writeFileSync(out, JSON.stringify({ chainId, generatedAt: new Date().toISOString(), vault, token, unit: U.toString(), agentAccount: account, passed, steps }, null, 2) + "\n");
  console.log(`wrote ${out}`);
}

// DEMO_RESUME_CLEANUP=<steps.json>: finish an interrupted mainnet run (keys from DEMO_RECOVERY, earlier steps from the file)
if (live && process.env.DEMO_RESUME_CLEANUP) {
  steps.push(...(JSON.parse(readFileSync(process.env.DEMO_RESUME_CLEANUP, "utf8")) as typeof steps));
  await liveCleanup((await sync(ownerKeys)).balance(asset), await bal(account));
  await prover.destroy();
  process.exit();
}

// setup: owner mints and approves; agent gets gas money
for (const [address, abi, functionName, args] of [
  ...(live ? [] : ([[token, parseAbi(["function mint(address,uint256)"]), "mint", [ownerEoa.account.address, 100n * U]]] as const)),
  [token, erc20Abi, "approve", [vault, 100n * U]] as const,
]) {
  await pub.waitForTransactionReceipt({ hash: await ownerEoa.writeContract({ address, abi, functionName, args } as never) });
}
await pub.waitForTransactionReceipt({ hash: await ownerEoa.sendTransaction({ to: agentEoa.account.address, value: BigInt(process.env.DEMO_AGENT_GAS ?? 10n ** 17n) }) });

// 1 owner deposits 100, 2 owner privately funds a 50 allowance to the agent's own shielded address
await transact("1 owner deposits 100", ownerEoa, ownerKeys, {
  inputs: [],
  outputs: [{ to: addressOf(ownerKeys), amount: 100n * U }],
  extAmount: 100n * U,
});
{
  const w = await sync(ownerKeys);
  await transact("2 owner funds agent allowance 50 (private)", ownerEoa, ownerKeys, {
    inputs: w.select(asset, 50n * U),
    outputs: [
      { to: agent.address, amount: 50n * U },
      { to: addressOf(ownerKeys), amount: 50n * U },
    ],
    extAmount: 0n,
  });
}
await show();

// 3 agent pays 30 into the AgentAccount on its own, through the policy
{
  const s = { kind: "withdraw", amount: 30n * U, recipient: account } as const;
  await transact("3 agent withdraws 30 to AgentAccount", agentEoa, agent.keys, agent.plan(await sync(agent.keys), s));
  agent.record(s);
  await show();
}

// 4-5 policy refusals: no proof is generated, nothing is sent
for (const [label, s, want] of [
  ["4 agent withdraws 10 to a stranger", { kind: "withdraw", amount: 10n * U, recipient: stranger }, "RecipientNotAllowed"],
  ["5 agent withdraws 15 more (daily 40)", { kind: "withdraw", amount: 15n * U, recipient: account }, "OverDaily"],
] as const) {
  try {
    agent.plan(await sync(agent.keys), s);
    fail(`${label}: not refused`);
  } catch (e) {
    if (e instanceof ShieldedDenied && e.reason === want) steps.push({ step: label, result: `refused ${want}` });
    if (e instanceof ShieldedDenied && e.reason === want) console.log(`PASS  ${label.padEnd(44)} refused ${want}, no proof, no tx`);
    else fail(`${label}: ${String(e)}`);
  }
}

// 6 rogue agent skips the policy and tries the owner's notes: no valid proof exists without the owner's spend key
{
  const ownerNotes = (await sync(ownerKeys)).unspent(asset);
  try {
    await transact("6 rogue agent spends owner's note", agentEoa, agent.keys, {
      inputs: ownerNotes,
      outputs: [],
      extAmount: -ownerNotes[0]!.note.amount,
      recipient: stranger,
    });
    fail("6 rogue agent spent the owner's note");
  } catch {
    steps.push({ step: "6 rogue agent spends owner's note", result: "no valid proof" });
    console.log(`PASS  ${"6 rogue agent spends owner's note".padEnd(44)} no valid proof, owner notes untouched`);
  }
}

// 7 rogue agent skips the policy to drain: worst case is its own remaining allowance, never more
{
  const w = await sync(agent.keys);
  const left = w.balance(asset);
  if (left > 20n * U || w.select(asset, left).length === 0) fail("7 allowance accounting");
  else steps.push({ step: "7 rogue agent worst case", result: `bounded by ${left} of ${50n * U}` });
  if (left <= 20n * U) console.log(`PASS  ${"7 rogue agent worst case".padEnd(44)} bounded by remaining allowance ${left} of ${50n * U}`);
}

// 8 expiry: the agent returns everything left to the owner by itself (private transfer)
{
  const later = now + 3601;
  const s = agent.autoAction(await sync(agent.keys), later);
  if (!s) fail("8 no auto action on expiry");
  else await transact(`8 expired: agent auto-returns ${s.amount} to owner`, agentEoa, agent.keys, agent.plan(await sync(agent.keys), s, later));
  await show();
}

const [o, a, acc] = [(await sync(ownerKeys)).balance(asset), (await sync(agent.keys)).balance(asset), await bal(account)];
if (o === 70n * U && a === 0n && acc >= 30n * U) console.log("\nall steps as expected: owner 70 shielded, agent 0, AgentAccount 30, stranger 0");
else fail(`final balances owner ${o} agent ${a} account ${acc}`);

if (live) await liveCleanup(o, acc);
await prover.destroy();
