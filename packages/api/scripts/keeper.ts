/**
 * Agreement keeper CLI. Finds AgreementEngine agreements on chain and sends `finalize` when every condition holds,
 * `refund` after the deadline. Both calls are permissionless and only ever pay the named payee / payer.
 *
 *   RPC_URL=… DEPLOYMENTS=contracts/deployments/chain-46630.json tsx scripts/keeper.ts            # plan only, sends nothing
 *   RPC_URL=… KEEPER_PRIVATE_KEY=0x… tsx scripts/keeper.ts --send [--loop 30]                     # send (keeper pays gas)
 *
 * The key only pays gas: it never receives funds and has no special rights. Keep it in an env file, never on the CLI.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { AgreementKeeper } from "../src/keeper";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const send = args.includes("--send");
const loopAt = args.indexOf("--loop");
const loopSec = loopAt >= 0 ? Number(args[loopAt + 1] ?? 30) : 0;
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
const depFile = process.env.DEPLOYMENTS ?? resolve(here, `../../../contracts/deployments/chain-${chainId}.json`);
const dep = JSON.parse(readFileSync(depFile, "utf8")) as { AgreementEngine: Address; SettlementFactory: Address; deployBlock?: number };
const fromBlock = BigInt(process.env.FROM_BLOCK ?? dep.deployBlock ?? 0);
const maxRange = process.env.LOG_RANGE ? BigInt(process.env.LOG_RANGE) : 50_000n;
const keeper = new AgreementKeeper(pub as never, { engine: dep.AgreementEngine, factory: dep.SettlementFactory }, fromBlock, { maxRange });

let wallet: ReturnType<typeof createWalletClient> | undefined;
if (send) {
  let k = process.env.KEEPER_PRIVATE_KEY ?? "";
  if (!k) throw new Error("--send needs KEEPER_PRIVATE_KEY (gas only)");
  if (!k.startsWith("0x")) k = `0x${k}`;
  const account = privateKeyToAccount(k as Hex);
  wallet = createWalletClient({ account, chain: { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } }, transport: http(rpc) });
  console.log(`keeper ${account.address} on chain ${chainId} (sends)`);
} else console.log(`keeper on chain ${chainId} (plan only; add --send to act)`);

async function tick() {
  const head = await keeper.sync();
  const block = await pub.getBlock({ blockNumber: head });
  const r = await keeper.plan(Number(block.timestamp));
  console.log(`head ${head}: ${r.tracked} open, ${r.waiting.length} waiting, ${r.actions.length} actionable, ${r.unrecoverable.length} unrecoverable`);
  for (const a of r.actions) {
    const what = a.kind === "finalize" ? `release ${a.amount} -> payee ${a.payee}` : `refund ${a.amount} -> payer ${a.payer}`;
    if (!wallet) {
      console.log(`  would ${a.kind} ${a.id.slice(0, 12)}… (${what})`);
      continue;
    }
    try {
      await pub.call({ account: wallet.account!.address, to: a.to, data: a.data });
      const hash = await wallet.sendTransaction({ account: wallet.account!, chain: wallet.chain, to: a.to, data: a.data });
      const rc = await pub.waitForTransactionReceipt({ hash });
      console.log(`  ${a.kind} ${a.id.slice(0, 12)}… ${rc.status} ${hash} (${what})`);
      if (rc.status === "success") keeper.settled(a.id);
    } catch (e) {
      // someone else finalized/refunded first, or a condition flipped: the next tick re-reads chain state
      console.log(`  skip ${a.id.slice(0, 12)}…: ${(e as Error).message.split("\n")[0]}`);
    }
  }
}

await tick();
while (loopSec > 0) {
  await new Promise((r) => setTimeout(r, loopSec * 1000));
  await tick().catch((e) => console.error(`tick failed: ${(e as Error).message.split("\n")[0]}`));
}
