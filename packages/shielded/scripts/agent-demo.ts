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
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CompiledCircuit } from "@noir-lang/noir_js";
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  addressOf,
  initHash,
  planTransact,
  randomShieldedKeys,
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
if (chainId === 4663) throw new Error("agent-demo refuses mainnet");
const dep = JSON.parse(
  readFileSync(resolve(here, `../../../contracts/deployments/shielded-chain-${chainId}.json`), "utf8"),
) as { ShieldedVault: Address; deployBlock?: number; testToken: Address };
const vault = dep.ShieldedVault;
const token = dep.testToken;
const fromBlock = BigInt(dep.deployBlock ?? 0);
const chain = {
  id: chainId,
  name: "local",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
};
const ownerEoa = createWalletClient({ account: privateKeyToAccount(pk), chain, transport: http(rpc) });
// the agent pays its own gas from a separate key; it never sees the owner's EOA or shielded keys
const agentEoa = createWalletClient({ account: privateKeyToAccount(generatePrivateKey()), chain, transport: http(rpc) });
const account = privateKeyToAccount(generatePrivateKey()).address; // stands in for the owner's AgentAccount
const stranger = privateKeyToAccount(generatePrivateKey()).address;
const asset = BigInt(token);
const bal = (a: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] });

await initHash();
const circuit = JSON.parse(readFileSync(resolve(here, "../artifacts/transact.json"), "utf8")) as CompiledCircuit;
const prover = await TransactProver.create(circuit);
const ownerKeys = randomShieldedKeys();
const now = Math.floor(Date.now() / 1000);
const agent = new ShieldedAgent(randomShieldedKeys(), {
  asset: token,
  withdrawTo: [account],
  owner: addressOf(ownerKeys),
  perCall: 30n,
  daily: 40n,
  validUntil: now + 3600,
});

async function sync(keys: ShieldedKeys): Promise<ShieldedWallet> {
  const w = new ShieldedWallet(keys);
  const [cs, ns] = await Promise.all([
    pub.getContractEvents({ address: vault, abi: SHIELDED_VAULT_ABI, eventName: "NewCommitment", fromBlock }),
    pub.getContractEvents({ address: vault, abi: SHIELDED_VAULT_ABI, eventName: "NewNullifier", fromBlock }),
  ]);
  w.ingestCommitments(
    cs.map((l) => ({ commitment: l.args.commitment!, index: Number(l.args.index!), encryptedOutput: l.args.encryptedOutput! })),
  );
  w.ingestNullifiers(ns.map((l) => l.args.nullifier!));
  return w;
}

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
  const hash = await payer.writeContract({ address: vault, abi: SHIELDED_VAULT_ABI, functionName: "transact", args: [args, plan.ext] });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted`);
  console.log(`PASS  ${label.padEnd(44)} proof ${String(ms).padStart(5)} ms · tx ${hash}`);
}
const fail = (label: string) => {
  console.log(`FAIL  ${label}`);
  process.exitCode = 1;
};
const show = async () =>
  console.log(
    `      owner shielded ${(await sync(ownerKeys)).balance(asset)} · agent shielded ${(await sync(agent.keys)).balance(asset)} · AgentAccount ${await bal(account)}`,
  );

// setup: owner mints and approves; agent gets gas money
for (const [address, abi, functionName, args] of [
  [token, parseAbi(["function mint(address,uint256)"]), "mint", [ownerEoa.account.address, 100n]],
  [token, erc20Abi, "approve", [vault, 100n]],
] as const) {
  await pub.waitForTransactionReceipt({ hash: await ownerEoa.writeContract({ address, abi, functionName, args } as never) });
}
await pub.waitForTransactionReceipt({ hash: await ownerEoa.sendTransaction({ to: agentEoa.account.address, value: 10n ** 17n }) });

// 1 owner deposits 100, 2 owner privately funds a 50 allowance to the agent's own shielded address
await transact("1 owner deposits 100", ownerEoa, ownerKeys, {
  inputs: [],
  outputs: [{ to: addressOf(ownerKeys), amount: 100n }],
  extAmount: 100n,
});
{
  const w = await sync(ownerKeys);
  await transact("2 owner funds agent allowance 50 (private)", ownerEoa, ownerKeys, {
    inputs: w.select(asset, 50n),
    outputs: [
      { to: agent.address, amount: 50n },
      { to: addressOf(ownerKeys), amount: 50n },
    ],
    extAmount: 0n,
  });
}
await show();

// 3 agent pays 30 into the AgentAccount on its own, through the policy
{
  const s = { kind: "withdraw", amount: 30n, recipient: account } as const;
  await transact("3 agent withdraws 30 to AgentAccount", agentEoa, agent.keys, agent.plan(await sync(agent.keys), s));
  agent.record(s);
  await show();
}

// 4-5 policy refusals: no proof is generated, nothing is sent
for (const [label, s, want] of [
  ["4 agent withdraws 10 to a stranger", { kind: "withdraw", amount: 10n, recipient: stranger }, "RecipientNotAllowed"],
  ["5 agent withdraws 15 more (daily 40)", { kind: "withdraw", amount: 15n, recipient: account }, "OverDaily"],
] as const) {
  try {
    agent.plan(await sync(agent.keys), s);
    fail(`${label}: not refused`);
  } catch (e) {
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
    console.log(`PASS  ${"6 rogue agent spends owner's note".padEnd(44)} no valid proof, owner notes untouched`);
  }
}

// 7 rogue agent skips the policy to drain: worst case is its own remaining allowance, never more
{
  const w = await sync(agent.keys);
  const left = w.balance(asset);
  if (left > 20n || w.select(asset, left).length === 0) fail("7 allowance accounting");
  else console.log(`PASS  ${"7 rogue agent worst case".padEnd(44)} bounded by remaining allowance ${left} of 50`);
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
if (o === 70n && a === 0n && acc === 30n) console.log("\nall steps as expected: owner 70 shielded, agent 0, AgentAccount 30, stranger 0");
else fail(`final balances owner ${o} agent ${a} account ${acc}`);
