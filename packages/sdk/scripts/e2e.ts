/**
 * Local e2e: REST v1 + SDK against a real BilateralEscrow on anvil. Fresh tokens, buyer opens a deal on chain,
 * then both sides fund only through `settlement.prepareFund` + `execute`, and the receipt comes back via the API.
 * Needs contracts/deployments/chain-31337.json (DeployT1) and DEMO_PRIVATE_KEY (deployer = factory owner).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { createApi, watchEscrow, WebhookHub } from "@blackout/api";
import { CoordinationRelay } from "@blackout/private-rfq";
import { buildReceipt, ReceiptError } from "@blackout/proofs";
import { type Abi, type Address, type Hex, createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Blackout, UnsafeActionError, verifyWebhook } from "../src";

const here = dirname(fileURLToPath(import.meta.url));
const contracts = resolve(here, "../../../contracts");
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const chain = { id: 31337, name: "anvil", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pub = createPublicClient({ chain, transport: http(rpc) });
if ((await pub.getChainId()) !== 31337) throw new Error("local e2e only");
const dep = JSON.parse(readFileSync(resolve(contracts, "deployments/chain-31337.json"), "utf8"));
const art = (f: string, c: string) => {
  const j = JSON.parse(readFileSync(resolve(contracts, `out/${f}/${c}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};
const root = privateKeyToAccount(process.env.DEMO_PRIVATE_KEY as Hex);
const wallet = (a: ReturnType<typeof privateKeyToAccount>) => createWalletClient({ account: a, chain, transport: http(rpc) });
const W = wallet(root);
const wait = (hash: Hex) => pub.waitForTransactionReceipt({ hash });
const write = async (w: ReturnType<typeof wallet>, address: Address, abi: Abi, functionName: string, args: unknown[]) => {
  const { request, result } = await pub.simulateContract({ account: w.account, address, abi, functionName, args });
  await wait(await w.writeContract(request));
  return result;
};

const Tok = art("MockToken.sol", "MockToken");
const escrowAbi = art("BilateralEscrow.sol", "BilateralEscrow").abi;
const deploy = async (args: unknown[]) => (await wait(await W.deployContract({ ...Tok, args }))).contractAddress!;
const usdg = await deploy(["Test USDG", "USDG", 6]);
const nvda = await deploy(["Test NVDA", "NVDA", 18]);
for (const t of [usdg, nvda]) await write(W, dep.SettlementFactory, parseAbi(["function setAsset(address,bool)"]), "setAsset", [t, true]);
const buyer = privateKeyToAccount(generatePrivateKey());
const seller = privateKeyToAccount(generatePrivateKey());
for (const a of [buyer, seller]) await wait(await W.sendTransaction({ to: a.address, value: 10n ** 18n }));
await write(W, usdg, Tok.abi, "mint", [buyer.address, 1_000n * 10n ** 6n]);
await write(W, nvda, Tok.abi, "mint", [seller.address, 10n * 10n ** 18n]);

// real HTTP receiver for signed webhooks
const got: { id: string; sig: string; body: string }[] = [];
const receiver = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    got.push({ id: String(req.headers["blackout-webhook-id"]), sig: String(req.headers["blackout-signature"]), body });
    res.writeHead(got.length === 1 ? 503 : 204).end(); // first delivery fails: exercises the retry path
  });
});
await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
const hookUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}/hook`;
let clock = Math.floor(Date.now() / 1000);
const hub = new WebhookHub({ allowInsecure: true, now: () => clock });
const watcher = watchEscrow(hub, { client: pub as never, escrow: dep.BilateralEscrow, chainId: 31337, fromBlock: (await pub.getBlockNumber()) + 1n });

const handler = createApi({
  webhooks: hub,
  apiKeys: { bk_e2e_buyer_0000000: "buyer", bk_e2e_seller_000000: "seller" },
  relay: new CoordinationRelay({ chainIds: [31337] }),
  defaultChainId: 31337,
  chainIds: [31337],
  markets: () => [],
  escrow: async () => dep.BilateralEscrow,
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
const sdk = (a: ReturnType<typeof privateKeyToAccount>) =>
  new Blackout({ baseUrl: "http://local", chainId: 31337, apiKey: a === buyer ? "bk_e2e_buyer_0000000" : "bk_e2e_seller_000000", walletClient: wallet(a), publicClient: pub as never, fetch: handler });

const sub = await sdk(buyer).webhooks.create(hookUrl, ["settlement.funded", "settlement.finalized"]);
console.log(`webhook ${sub.id} (secret shown once: ${sub.secret.slice(0, 10)}…)`);

const block = await pub.getBlock();
const terms = {
  buyer: buyer.address,
  seller: seller.address,
  payToken: usdg,
  payAmount: (450n * 10n ** 6n).toString(),
  deliverToken: nvda,
  deliverAmount: (2n * 10n ** 18n).toString(),
  deadline: Number(block.timestamp) + 1800,
  salt: `0x${"ab".repeat(32)}` as Hex,
};
const tuple = { ...terms, payAmount: BigInt(terms.payAmount), deliverAmount: BigInt(terms.deliverAmount), deadline: BigInt(terms.deadline) };
const id = (await write(wallet(buyer), dep.BilateralEscrow, escrowAbi, "create", [tuple])) as Hex;
console.log(`deal ${id} opened on chain by buyer`);

const B = sdk(buyer);
const S = sdk(seller);
console.log("GET settlement:", (await B.settlement.get(id)).status);
const bTx = await B.settlement.prepareFund(id, terms);
console.log("buyer prepared:", bTx.summary);
try {
  await B.settlement.execute(bTx);
  throw new Error("execute without confirm must refuse");
} catch (e) {
  if (!(e instanceof UnsafeActionError)) throw e;
  console.log("execute without confirm: refused");
}
console.log("dry run:", JSON.stringify(await B.settlement.execute(bTx, { dryRun: true })));
const rb = await B.settlement.execute(bTx, { confirm: true });
console.log(`buyer funded (${rb.hashes.length} txs: approve + fund) -> ${(await B.settlement.get(id)).status}`);
await S.settlement.prepareFund(id, { ...terms, payAmount: "1" }).then(
  () => {
    throw new Error("tampered terms must be refused");
  },
  (e) => console.log("tampered terms:", e.code),
);
const sTx = await S.settlement.prepareFund(id, terms);
console.log("seller prepared:", sTx.summary);
await S.settlement.execute(sTx, { confirm: true });
console.log("after seller fund:", (await S.settlement.get(id)).status);
const bal = await pub.readContract({ address: nvda, abi: Tok.abi, functionName: "balanceOf", args: [buyer.address] });
console.log(`buyer NVDA balance ${Number(bal) / 1e18}`);
const r = await B.receipts.get(id);
console.log(`receipt via API: ${r.settlementId === id ? "matches" : "MISMATCH"}, tx ${r.txHash}`);
await S.settlement.prepareFund(id, terms).catch((e) => console.log("fund after close:", e.code));
// webhooks: scan escrow logs, deliver, retry the failed one
console.log("escrow events seen:", await watcher.poll(), "| re-poll:", await watcher.poll());
await hub.flush();
clock += 10;
await hub.flush();
const deliveries = await sdk(buyer).webhooks.deliveries(sub.id);
console.log("deliveries:", deliveries.map((d) => `${d.type}:${d.status}x${d.attempts}`).join(", "));
const verified = got.every((g) => verifyWebhook({ secret: sub.secret, id: g.id, body: g.body, signature: g.sig, now: clock }));
const types = got.map((g) => JSON.parse(g.body).type as string);
console.log(`receiver got ${got.length} POSTs (${types.join(", ")}), all signatures valid: ${verified}`);
const leaks = got.some((g) => /payAmount|deliverAmount|450|seller"|buyer"/.test(g.body));
console.log("payload carries terms/sizes:", leaks);
console.log("forged signature accepted:", verifyWebhook({ secret: "whsec_wrong", id: got[0]!.id, body: got[0]!.body, signature: got[0]!.sig, now: clock }));
console.log("seller sees buyer's webhooks:", (await sdk(seller).webhooks.list()).length);
receiver.close();
if (!verified || leaks || !deliveries.every((d) => d.status === "delivered")) throw new Error("webhook check failed");
console.log("e2e ok");
