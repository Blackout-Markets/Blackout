/**
 * Local e2e: REST v1 + SDK against a real BilateralEscrow on anvil. Fresh tokens, buyer opens a deal on chain,
 * then both sides fund only through `settlement.prepareFund` + `execute`, and the receipt comes back via the API.
 * Needs contracts/deployments/chain-31337.json (DeployT1) and DEMO_PRIVATE_KEY (deployer = factory owner).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "@blackout/api";
import { CoordinationRelay } from "@blackout/private-rfq";
import { buildReceipt, ReceiptError } from "@blackout/proofs";
import { type Abi, type Address, type Hex, createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Blackout, UnsafeActionError } from "../src";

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

const handler = createApi({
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
  new Blackout({ baseUrl: "http://local", chainId: 31337, walletClient: wallet(a), publicClient: pub as never, fetch: handler });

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
console.log("e2e ok");
