/**
 * Local e2e for gasless funding against a real BilateralEscrow on anvil: the buyer opens and funds a deal, the
 * seller holds zero ETH and only signs two EIP-712 messages prepared by the API (Fund + EIP-2612 Permit), and a
 * relayer submits `fundFor`. The trade settles atomically, the seller still has zero ETH, the relayer gains no tokens.
 * Needs contracts/deployments/chain-31337.json (DeployT1) and DEMO_PRIVATE_KEY (deployer = factory owner).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "../src";
import { CoordinationRelay, termsTuple } from "@blackout/private-rfq";
import { BILATERAL_ESCROW_ABI } from "@blackout/proofs";
import { type Abi, type Address, type Hex, createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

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
const must = (c: unknown, m: string) => {
  if (!c) throw new Error(`gasless e2e failed: ${m}`);
};
const root = privateKeyToAccount(process.env.DEMO_PRIVATE_KEY as Hex);
type Acct = ReturnType<typeof privateKeyToAccount>;
const wallet = (a: Acct) => createWalletClient({ account: a, chain, transport: http(rpc) });
const wait = (hash: Hex) => pub.waitForTransactionReceipt({ hash });
const W = wallet(root);
const setAsset = parseAbi(["function setAsset(address,bool)"]);

const Usd = art("MockToken.sol", "MockToken");
const Stock = art("PermitToken.sol", "PermitToken");
const usdg = (await wait(await W.deployContract({ ...Usd, args: ["Test USDG", "USDG", 6] }))).contractAddress!;
const tsla = (await wait(await W.deployContract({ ...Stock, args: ["Tesla", "TSLA"] }))).contractAddress!;
for (const t of [usdg, tsla]) await wait(await W.writeContract({ address: dep.SettlementFactory, abi: setAsset, functionName: "setAsset", args: [t, true] }));

const buyer = privateKeyToAccount(generatePrivateKey());
const seller = privateKeyToAccount(generatePrivateKey()); // never receives ETH
await wait(await W.sendTransaction({ to: buyer.address, value: 10n ** 18n }));
await wait(await W.writeContract({ address: usdg, abi: Usd.abi, functionName: "mint", args: [buyer.address, 2_000n * 10n ** 6n] }));
await wait(await W.writeContract({ address: tsla, abi: Stock.abi, functionName: "mint", args: [seller.address, 5n * 10n ** 18n] }));

const clock = Number((await pub.getBlock()).timestamp);
const handler = createApi({
  relay: new CoordinationRelay({ chainIds: [31337] }),
  defaultChainId: 31337,
  chainIds: [31337],
  markets: () => [],
  escrow: async () => dep.BilateralEscrow,
  client: () => pub as never,
  receipt: async () => ({ ok: false, status: 404, error: "n/a" }),
  rateLimit: { anonymous: 0 },
  now: () => clock,
});
const api = async <T>(path: string, body: unknown): Promise<T> => {
  const r = await handler(new Request(`http://x/api/v1${path}?chainId=31337`, { method: "POST", body: JSON.stringify(body) }));
  const j = (await r.json()) as T & { error?: { code: string; message: string } };
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${j.error?.code}: ${j.error?.message}`), { code: j.error?.code });
  return j;
};

// buyer opens and funds its USDG leg (normal, gas-paying)
const terms = {
  buyer: buyer.address,
  seller: seller.address,
  payToken: usdg,
  payAmount: "2000000000",
  deliverToken: tsla,
  deliverAmount: "5000000000000000000",
  deadline: clock + 3600,
  salt: `0x${"00".repeat(32)}` as Hex,
};
const B = wallet(buyer);
await wait(await B.writeContract({ address: usdg, abi: Usd.abi, functionName: "approve", args: [dep.BilateralEscrow, 2_000n * 10n ** 6n] }));
const open = await wait(await B.writeContract({ address: dep.BilateralEscrow, abi: BILATERAL_ESCROW_ABI, functionName: "createAndFund", args: [termsTuple(terms as never)] } as never));
const id = open.logs.find((l) => l.address.toLowerCase() === dep.BilateralEscrow.toLowerCase())!.topics[1] as Hex;
must(open.status === "success" && id?.length === 66, "createAndFund");
console.log(`deal ${id.slice(0, 12)}… opened and funded by the buyer`);

// seller: two signatures, no transaction
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Typed = any;
const g = await api<{ fund: Typed; permit: Typed | null; summary: string }>(`/settlements/${id}/gasless`, { from: seller.address, terms });
must(g.permit, "PermitToken must yield a permit to sign");
const signature = await seller.signTypedData(g.fund);
const permitSignature = await seller.signTypedData(g.permit!);
console.log(`seller signed Fund + Permit (${g.summary.slice(0, 60)}…)`);

const forged = await api(`/settlements/${id}/fund-for`, { party: seller.address, terms, signature: await buyer.signTypedData(g.fund), from: root.address }).then(
  () => "OK",
  (e: { code: string }) => e.code,
);
must(forged === "BAD_SIGNATURE", `forged Fund signature must be refused, got ${forged}`);

// relayer submits
const call = await api<{ to: Address; data: Hex; from: Address }>(`/settlements/${id}/fund-for`, {
  party: seller.address,
  terms,
  signature,
  permitSignature,
  permitDeadline: g.permit!.message.deadline,
  from: root.address,
});
const bal = async (t: Address, a: Address) => (await pub.readContract({ address: t, abi: Usd.abi, functionName: "balanceOf", args: [a] })) as bigint;
const relayerBefore = [await bal(usdg, root.address), await bal(tsla, root.address)];
const r = await wait(await W.sendTransaction({ to: call.to, data: call.data }));
must(r.status === "success", "fundFor reverted");
const [, , , closed] = (await pub.readContract({ address: dep.BilateralEscrow, abi: BILATERAL_ESCROW_ABI, functionName: "deals", args: [id] } as never)) as [Hex, boolean, boolean, boolean];
must(closed, "deal must be closed (settled)");
must((await pub.getBalance({ address: seller.address })) === 0n, "seller must still hold 0 ETH");
must((await bal(usdg, seller.address)) === 2_000n * 10n ** 6n, "seller received USDG");
must((await bal(tsla, buyer.address)) === 5n * 10n ** 18n, "buyer received TSLA");
must((await bal(usdg, root.address)) === relayerBefore[0] && (await bal(tsla, root.address)) === relayerBefore[1], "relayer gains no tokens");
console.log(`relayer sent fundFor (gas ${r.gasUsed}): settled; seller 0 ETH, +2000 USDG; buyer +5 TSLA; relayer +0 tokens`);

const again = await api(`/settlements/${id}/gasless`, { from: seller.address, terms }).then(
  () => "OK",
  (e: { code: string }) => e.code,
);
must(again === "CLOSED", `re-use after settlement must be refused, got ${again}`);
console.log("gasless e2e ok");
