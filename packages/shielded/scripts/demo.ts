/**
 * T3 shielded demo against a live chain (brief §9, "testnet demo"):
 *   public deposit -> shielded balance -> private transfer -> spend protection -> withdrawal.
 *
 *   RPC_URL=http://127.0.0.1:8545 DEMO_PRIVATE_KEY=0x… [DEMO_AMOUNT=1|10|100] pnpm --filter @blackout/shielded demo
 *
 * Reads contracts/deployments/shielded-chain-<id>.json. Refuses mainnet. The demo key pays gas and the public
 * deposit; Alice and Bob's shielded keys are random and live only in this process.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CompiledCircuit } from "@noir-lang/noir_js";
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  formatUnits,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  addressOf,
  initHash,
  planTransact,
  randomShieldedKeys,
  SHIELDED_VAULT_ABI,
  ShieldedWallet,
  TransactProver,
  type OutputSpec,
  type ShieldedKeys,
  type SpendInput,
} from "../src";

const MAINNET = 4663;
const here = dirname(fileURLToPath(import.meta.url));
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const pk = process.env.DEMO_PRIVATE_KEY as Hex | undefined;
if (!pk) throw new Error("set DEMO_PRIVATE_KEY (test key only)");
const host = new URL(rpc).host;

const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
if (chainId === MAINNET) throw new Error("demo refuses mainnet");
const dep = JSON.parse(
  readFileSync(resolve(here, `../../../contracts/deployments/shielded-chain-${chainId}.json`), "utf8"),
) as {
  ShieldedVault: Address;
  deployBlock?: number;
  testToken: Address;
  assets: Address[];
};
const vault = dep.ShieldedVault;
// public RPCs cap eth_getLogs ranges, so scan from the deployment block rather than genesis
const fromBlock = BigInt(dep.deployBlock ?? 0);
const token =
  (process.env.DEMO_TOKEN as Address | undefined) ??
  (dep.testToken !== "0x0000000000000000000000000000000000000000" ? dep.testToken : dep.assets[0]!);
const account = privateKeyToAccount(pk);
const wallet = createWalletClient({
  account,
  transport: http(rpc),
  chain: {
    id: chainId,
    name: host,
    nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  },
});
const decimals = await pub.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
// DEMO_AMOUNT = whole tokens behind the script's "100" deposit (default 100); e.g. 1 runs the same flow at 1/100 size
const demoAmount = process.env.DEMO_AMOUNT ?? "100";
if (!["1", "10", "100"].includes(demoAmount)) throw new Error("DEMO_AMOUNT must be 1, 10 or 100");
const U = 10n ** BigInt(decimals - (3 - demoAmount.length));
const fmt = (x: bigint) => formatUnits(x, decimals);

console.log(`chain ${chainId} via ${host}\nvault ${vault}\nasset ${token}\npayer ${account.address}\n`);

await initHash();
const circuit = JSON.parse(readFileSync(resolve(here, "../artifacts/transact.json"), "utf8")) as CompiledCircuit;
const prover = await TransactProver.create(circuit);
const alice = randomShieldedKeys();
const bob = randomShieldedKeys();
const asset = BigInt(token);

async function sync(keys: ShieldedKeys): Promise<ShieldedWallet> {
  const w = new ShieldedWallet(keys);
  const [cs, ns] = await Promise.all([
    pub.getContractEvents({ address: vault, abi: SHIELDED_VAULT_ABI, eventName: "NewCommitment", fromBlock }),
    pub.getContractEvents({ address: vault, abi: SHIELDED_VAULT_ABI, eventName: "NewNullifier", fromBlock }),
  ]);
  w.ingestCommitments(
    cs.map((l) => ({
      commitment: l.args.commitment!,
      index: Number(l.args.index!),
      encryptedOutput: l.args.encryptedOutput!,
    })),
  );
  w.ingestNullifiers(ns.map((l) => l.args.nullifier!));
  return w;
}

async function transact(
  label: string,
  keys: ShieldedKeys,
  inputs: SpendInput[],
  outputs: OutputSpec[],
  extAmount: bigint,
  recipient?: Address,
) {
  const w = await sync(keys);
  const plan = planTransact({ keys, tree: w.tree, token, inputs, outputs, extAmount, recipient, chainId, vault });
  const t0 = performance.now();
  const { args } = await prover.prove(plan);
  const ms = Math.round(performance.now() - t0);
  const hash = await wallet.writeContract({
    address: vault,
    abi: SHIELDED_VAULT_ABI,
    functionName: "transact",
    args: [args, plan.ext],
    chain: wallet.chain,
    account,
  });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted`);
  console.log(`${label.padEnd(10)} proof ${ms} ms · gas ${r.gasUsed} · tx ${hash}`);
  return { plan, args, receipt: r };
}

// 1 public deposit
if (dep.testToken === token) {
  const h = await wallet.writeContract({
    address: token,
    abi: parseAbi(["function mint(address,uint256)"]),
    functionName: "mint",
    args: [account.address, 100n * U],
    chain: wallet.chain,
    account,
  });
  await pub.waitForTransactionReceipt({ hash: h });
}
const allowance = await pub.readContract({
  address: token,
  abi: erc20Abi,
  functionName: "allowance",
  args: [account.address, vault],
});
if (allowance < 100n * U) {
  const h = await wallet.writeContract({
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [vault, 100n * U],
    chain: wallet.chain,
    account,
  });
  await pub.waitForTransactionReceipt({ hash: h });
}
await transact("deposit", alice, [], [{ to: addressOf(alice), amount: 100n * U }], 100n * U);
console.log(`  alice shielded balance ${fmt((await sync(alice)).balance(asset))}`);

// 2 private transfer
const aliceW = await sync(alice);
const spent = aliceW.select(asset, 60n * U);
const tr = await transact(
  "transfer",
  alice,
  spent,
  [
    { to: addressOf(bob), amount: 60n * U },
    { to: addressOf(alice), amount: 40n * U },
  ],
  0n,
);
const xferLogs = tr.receipt.logs.filter((l) => l.address.toLowerCase() === vault.toLowerCase());
console.log(
  `  public sees ${xferLogs.length} vault logs (2 nullifiers, 2 commitments + ciphertexts), no amount, no asset, no Transfer`,
);
console.log(
  `  alice ${fmt((await sync(alice)).balance(asset))} · bob ${fmt((await sync(bob)).balance(asset))} (each sees only their own)`,
);

// 3 spend protection: re-spend Alice's first note
{
  const w = await sync(alice);
  const plan = planTransact({
    keys: alice,
    tree: w.tree,
    token,
    inputs: spent,
    outputs: [{ to: addressOf(alice), amount: spent[0]!.note.amount }],
    extAmount: 0n,
    chainId,
    vault,
  });
  const { args } = await prover.prove(plan);
  try {
    await pub.simulateContract({
      address: vault,
      abi: SHIELDED_VAULT_ABI,
      functionName: "transact",
      args: [args, plan.ext],
      account,
    });
    throw new Error("double spend was NOT rejected");
  } catch (e) {
    const name =
      (e as { cause?: { data?: { errorName?: string } } }).cause?.data?.errorName ??
      (e as Error).message.split("\n")[0];
    if (!/NullifierSpent/.test(String(name))) throw e;
    console.log(`double     valid proof for a spent note -> reverted ${name}`);
  }
}

// 4 withdrawal: Bob withdraws 25 to the payer address
const before = await pub.readContract({
  address: token,
  abi: erc20Abi,
  functionName: "balanceOf",
  args: [account.address],
});
const bobW = await sync(bob);
await transact(
  "withdraw",
  bob,
  bobW.select(asset, 25n * U),
  [{ to: addressOf(bob), amount: 35n * U }],
  -25n * U,
  account.address,
);
const after = await pub.readContract({
  address: token,
  abi: erc20Abi,
  functionName: "balanceOf",
  args: [account.address],
});
console.log(`  recipient +${fmt(after - before)} public · bob shielded ${fmt((await sync(bob)).balance(asset))}`);
console.log(
  `  vault holds ${fmt(await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [vault] }))}`,
);

await prover.destroy();
