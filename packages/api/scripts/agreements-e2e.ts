/**
 * Local e2e for agreement templates against a real AgreementEngine on anvil: every template compiles, creates on
 * chain with the API-prepared calls, and its terms hash matches AgreementEngine.hashAgreement. Then panel (2 of 3)
 * and payer_or_arbiter release through attest + finalize, and an unconfirmed arbiter_escrow refunds after expiry.
 * Needs contracts/deployments/chain-31337.json (DeployT1) and DEMO_PRIVATE_KEY (deployer = factory owner).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AgreementKeeper, createApi, type AgreementStruct } from "../src";
import { CoordinationRelay } from "@blackout/private-rfq";
import { AGREEMENT_ENGINE_ABI } from "@blackout/proofs";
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
const root = privateKeyToAccount(process.env.DEMO_PRIVATE_KEY as Hex);
type Acct = ReturnType<typeof privateKeyToAccount>;
const wallet = (a: Acct) => createWalletClient({ account: a, chain, transport: http(rpc) });
const wait = (hash: Hex) => pub.waitForTransactionReceipt({ hash });
const must = (c: unknown, m: string) => {
  if (!c) throw new Error(`agreements e2e failed: ${m}`);
};

const Tok = art("MockToken.sol", "MockToken");
const W = wallet(root);
const usdg = (await wait(await W.deployContract({ ...Tok, args: ["Test USDG", "USDG", 6] }))).contractAddress!;
await wait(await W.writeContract({ address: dep.SettlementFactory, abi: parseAbi(["function setAsset(address,bool)"]), functionName: "setAsset", args: [usdg, true] }));

const fresh = () => privateKeyToAccount(generatePrivateKey());
const [payer, payee, a1, a2, a3] = [fresh(), fresh(), fresh(), fresh(), fresh()];
for (const a of [payer, payee, a1, a2, a3]) await wait(await W.sendTransaction({ to: a.address, value: 10n ** 18n }));
await wait(await W.writeContract({ address: usdg, abi: Tok.abi, functionName: "mint", args: [payer.address, 10_000n * 10n ** 6n] }));
const Feed = art("MockPriceFeed.sol", "MockPriceFeed");
const feed = (await wait(await W.deployContract({ ...Feed, args: [8] }))).contractAddress!;
const pushPrice = async (p: bigint) => wait(await W.writeContract({ address: feed, abi: Feed.abi, functionName: "push", args: [p] }));
await pushPrice(400n * 10n ** 8n);

let clock = Number((await pub.getBlock()).timestamp);
const handler = createApi({
  relay: new CoordinationRelay({ chainIds: [31337] }),
  defaultChainId: 31337,
  chainIds: [31337],
  markets: () => [],
  escrow: async () => dep.BilateralEscrow,
  agreements: async () => ({
    engine: dep.AgreementEngine,
    factory: dep.SettlementFactory,
    registry: dep.SettlementRegistry,
    time: dep.TimeCondition,
    deadline: dep.DeadlineCondition,
    settlement: dep.SettlementCondition,
    attestation: dep.AttestationCondition,
    composite: dep.CompositeCondition,
    objection: dep.ObjectionCondition,
    priceTrigger: dep.PriceTriggerCondition,
  }),
  client: () => pub as never,
  receipt: async () => ({ ok: false, status: 404, error: "n/a" }),
  rateLimit: { anonymous: 0 },
  now: () => clock,
});
type ApiErr = Error & { status?: number; code?: string };
const fails = (p: Promise<unknown>) => p.then(() => ({ code: "OK" }) as ApiErr, (e: ApiErr) => e);
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const r = await handler(new Request(`http://x/api/v1${path}?chainId=31337`, { method, body: body ? JSON.stringify(body) : undefined }));
  const j = (await r.json()) as T & { error?: { code: string; message: string } };
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${j.error?.code}: ${j.error?.message}`), { status: r.status, code: j.error?.code });
  return j;
};
type Step = { to: Address; data: Hex; from: Address; summary: string };
const send = async (a: Acct, s: Step) => {
  must(s.from.toLowerCase() === a.address.toLowerCase(), `step for ${s.from}, sending as ${a.address}`);
  const r = await wait(await wallet(a).sendTransaction({ to: s.to, data: s.data }));
  must(r.status === "success", `tx reverted: ${s.summary}`);
  return r;
};
const created = new Map<string, { id: Hex; agreement: AgreementStruct }>();

const { templates } = await api<{ templates: { id: string; available: boolean }[] }>("GET", "/agreements/templates");
must(templates.every((t) => t.available), "all templates available on anvil");
console.log(`templates: ${templates.map((t) => t.id).join(", ")}`);
const base = { payer: payer.address, payee: payee.address, asset: usdg, amount: "100000000" };
const PARAMS: Record<string, Record<string, unknown>> = {
  arbiter_escrow: { arbiter: a1.address },
  delivery_vs_payment: {},
  milestone: { attestor: a1.address, notBefore: clock + 30 },
  panel: { arbiters: [a1.address, a2.address, a3.address], k: 2 },
  payer_or_arbiter: { arbiter: a1.address },
  after_deal: { settlementId: `0x${"ab".repeat(32)}` },
  time_lock: { unlockAt: clock + 90 },
  optimistic: { objector: payer.address, windowEnds: clock + 30 },
  price_trigger: { feed, direction: 0, threshold: String(450n * 10n ** 8n), maxAge: 3600 },
  performance_bond: { arbiter: a1.address, dueAt: clock + 400 },
};
const optimisticB = { objector: payer.address, windowEnds: clock + 30 };
for (const t of templates) {
  const p = await api<{ agreement: AgreementStruct; termsHash: Hex; steps: Step[] }>("POST", "/agreements", { ...base, template: t.id, params: PARAMS[t.id], deadline: clock + (t.id === "performance_bond" ? 3000 : 600) });
  const onchainHash = (await pub.readContract({ address: dep.AgreementEngine, abi: AGREEMENT_ENGINE_ABI, functionName: "hashAgreement", args: [{ ...p.agreement, amount: BigInt(p.agreement.amount), deadline: BigInt(p.agreement.deadline) }] } as never)) as Hex;
  must(onchainHash === p.termsHash, `${t.id}: TS hash ${p.termsHash} != engine ${onchainHash}`);
  await send(payer, p.steps[0]!);
  const r = await send(payer, p.steps[1]!);
  const log = r.logs.find((l) => l.address.toLowerCase() === dep.SettlementFactory.toLowerCase());
  const id = log!.topics[1] as Hex;
  created.set(t.id, { id, agreement: p.agreement });
  const st = await api<{ conditionsMet: boolean; registryStatus: string }>("POST", `/agreements/${id}/status`, { agreement: p.agreement });
  console.log(`  ${t.id.padEnd(20)} created ${id.slice(0, 10)}… gas ${r.gasUsed} hash=engine ✓ met=${st.conditionsMet} ${st.registryStatus}`);
  must(st.registryStatus === "Funded" && st.conditionsMet === false, `${t.id} should start Funded and unmet`);
}

// a second optimistic agreement the payer objects to inside the window
const ob = await api<{ agreement: AgreementStruct; steps: Step[] }>("POST", "/agreements", { ...base, template: "optimistic", params: optimisticB, deadline: clock + 600 });
await send(payer, ob.steps[0]!);
const obr = await send(payer, ob.steps[1]!);
const obId = obr.logs.find((l) => l.address.toLowerCase() === dep.SettlementFactory.toLowerCase())!.topics[1] as Hex;
await send(payer, await api<Step>("POST", `/agreements/${obId}/object`, { from: payer.address }));

// a second bond nobody claims: refund stays refused until the claim period (deadline) ends
const bb = await api<{ agreement: AgreementStruct; steps: Step[] }>("POST", "/agreements", { ...base, template: "performance_bond", params: { arbiter: a1.address, dueAt: clock + 400 }, deadline: clock + 3000 });
await send(payer, bb.steps[0]!);
const bondB = (await send(payer, bb.steps[1]!)).logs.find((l) => l.address.toLowerCase() === dep.SettlementFactory.toLowerCase())!.topics[1] as Hex;
const bond = created.get("performance_bond")!;
await send(a1, await api<Step>("POST", `/agreements/${bond.id}/attest`, { from: a1.address }));
const bondEarly = await fails(api("POST", `/agreements/${bond.id}/finalize`, { agreement: bond.agreement, from: payee.address }));
must(bondEarly.code === "CONDITIONS_UNMET", `bond claim before dueAt: ${bondEarly.code}`);

// vesting: 3 tranches of 1 USDG, unlocking at +100, +1100, +2100 from now
const vNow = Number((await pub.getBlock()).timestamp);
const vest = await api<{ total: string; tranches: { unlockAt: number; amount: string; agreement: AgreementStruct; termsHash: Hex }[]; steps: Step[] }>("POST", "/agreements/vesting", {
  payer: payer.address, payee: payee.address, asset: usdg, amount: "3000000", firstUnlock: vNow + 100, tranches: 3, interval: 1000, claimWindow: 3600,
});
must(vest.steps.length === 4, "approve + 3 creates");
await send(payer, vest.steps[0]!);
const vIds: Hex[] = [];
for (const s of vest.steps.slice(1)) vIds.push((await send(payer, s)).logs.find((l) => l.address.toLowerCase() === dep.SettlementFactory.toLowerCase())!.topics[1] as Hex);
const v0 = await fails(api("POST", `/agreements/${vIds[0]}/finalize`, { agreement: vest.tranches[0]!.agreement, from: payee.address }));
must(v0.code === "CONDITIONS_UNMET", `tranche 1 before unlock: ${v0.code}`);

// panel: 1 of 3 is not enough, 2 of 3 releases
const panel = created.get("panel")!;
const attest = async (a: Acct, id: Hex) => send(a, await api<Step>("POST", `/agreements/${id}/attest`, { from: a.address }));
await attest(a1, panel.id);
const early = await api<{ conditionsMet: boolean }>("POST", `/agreements/${panel.id}/status`, { agreement: panel.agreement });
must(!early.conditionsMet, "panel met with 1 of 3");
const refused = await fails(api("POST", `/agreements/${panel.id}/finalize`, { agreement: panel.agreement, from: payee.address }));
must(refused.code === "CONDITIONS_UNMET", `finalize early must be refused, got ${refused.code}`);
await attest(a3, panel.id);
const before = await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payee.address] }) as bigint;
await send(payee, await api<Step>("POST", `/agreements/${panel.id}/finalize`, { agreement: panel.agreement, from: payee.address }));
const after = await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payee.address] }) as bigint;
console.log(`panel 2-of-3: 1 attest -> unmet, finalize refused CONDITIONS_UNMET; 2 attests -> payee +${Number(after - before) / 1e6} USDG`);
must(after - before === 100_000_000n, "panel paid");

// payer_or_arbiter: arbiter alone releases; a stranger attesting does nothing
const poa = created.get("payer_or_arbiter")!;
await attest(a2, poa.id);
must(!(await api<{ conditionsMet: boolean }>("POST", `/agreements/${poa.id}/status`, { agreement: poa.agreement })).conditionsMet, "stranger attest must not count");
await attest(a1, poa.id);
await send(a3, await api<Step>("POST", `/agreements/${poa.id}/finalize`, { agreement: poa.agreement, from: a3.address }));
console.log("payer_or_arbiter: stranger attest ignored, arbiter attest -> released by a third party");

// time_lock: only after unlockAt
const tl = created.get("time_lock")!;
must(!(await api<{ canFinalize: boolean }>("POST", `/agreements/${tl.id}/status`, { agreement: tl.agreement })).canFinalize, "time lock early");
await pub.request({ method: "evm_increaseTime" as never, params: [100] as never });
await pub.request({ method: "evm_mine" as never, params: [] as never });
clock += 100;
await send(payee, await api<Step>("POST", `/agreements/${tl.id}/finalize`, { agreement: tl.agreement, from: payee.address }));
console.log("time_lock: refused before unlock, released after");
const opt = created.get("optimistic")!;
await send(payee, await api<Step>("POST", `/agreements/${opt.id}/finalize`, { agreement: opt.agreement, from: payee.address }));
const blocked = await api<{ conditionsMet: boolean }>("POST", `/agreements/${obId}/status`, { agreement: ob.agreement });
must(!blocked.conditionsMet, "objected agreement must stay unmet after the window");
console.log("optimistic: unobjected released after the window; payer objection inside the window keeps the other locked");

// price_trigger: unmet at 400, a 460 round is latched via /trigger, release survives the price falling back
const pt = created.get("price_trigger")!;
must(!(await api<{ conditionsMet: boolean }>("POST", `/agreements/${pt.id}/status`, { agreement: pt.agreement })).conditionsMet, "price below threshold");
const below = await fails(api("POST", `/agreements/${pt.id}/finalize`, { agreement: pt.agreement, from: payee.address }));
must(below.code === "CONDITIONS_UNMET", `price finalize early: ${below.code}`);
const noCross = await fails(api("POST", `/agreements/${pt.id}/trigger`, { from: a2.address, params: pt.agreement.conditions[0]!.params }));
must(noCross.code === "TRIGGER_NOT_MET", `trigger at 400: ${noCross.code}`);
await pushPrice(460n * 10n ** 8n);
await send(a2, await api<Step>("POST", `/agreements/${pt.id}/trigger`, { from: a2.address, params: pt.agreement.conditions[0]!.params }));
await pushPrice(420n * 10n ** 8n);
must((await api<{ conditionsMet: boolean }>("POST", `/agreements/${pt.id}/status`, { agreement: pt.agreement })).conditionsMet, "latched trigger holds after the price falls back");
const ptb = (await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payee.address] })) as bigint;
await send(a3, await api<Step>("POST", `/agreements/${pt.id}/finalize`, { agreement: pt.agreement, from: a3.address }));
const pta = (await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payee.address] })) as bigint;
must(pta - ptb === 100_000_000n, "price trigger paid");
console.log("price_trigger: unmet at 400, refused CONDITIONS_UNMET, trigger refused TRIGGER_NOT_MET; 460 round latched by a third party, price back to 420, still released");

// tampered terms are refused
const ae = created.get("arbiter_escrow")!;
const tampered = await fails(api("POST", `/agreements/${ae.id}/status`, { agreement: { ...ae.agreement, amount: "1" } }));
must(tampered.code === "TERMS_MISMATCH", `tampered terms: ${tampered.code}`);

// arbiter_escrow never confirmed -> refund after the deadline
const early2 = await fails(api("POST", `/agreements/${ae.id}/refund`, { agreement: ae.agreement, from: payer.address }));
must(early2.code === "NOT_EXPIRED", `early refund: ${early2.code}`);
await pub.request({ method: "evm_increaseTime" as never, params: [700] as never });
await pub.request({ method: "evm_mine" as never, params: [] as never });
clock += 700;
const pb = await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payer.address] }) as bigint;
await send(payer, await api<Step>("POST", `/agreements/${ae.id}/refund`, { agreement: ae.agreement, from: payer.address }));
const pa = await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payer.address] }) as bigint;
const st = await api<{ closed: boolean; registryStatus: string }>("POST", `/agreements/${ae.id}/status`, { agreement: ae.agreement }).catch(() => undefined);
console.log(`arbiter_escrow: tampered terms -> TERMS_MISMATCH, early refund -> NOT_EXPIRED, after deadline payer +${Number(pa - pb) / 1e6} USDG ${st?.registryStatus ?? ""}`);
must(pa - pb === 100_000_000n, "refunded");
// performance bond: default was confirmed early; now past dueAt it pays the payee. The unclaimed bond is not refundable yet.
const bal = async (a: Address) => (await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [a] })) as bigint;
const pBond = await bal(payee.address);
await send(payee, await api<Step>("POST", `/agreements/${bond.id}/finalize`, { agreement: bond.agreement, from: payee.address }));
must((await bal(payee.address)) - pBond === 100_000_000n, "bond paid out");
const bRef = await fails(api("POST", `/agreements/${bondB}/refund`, { agreement: bb.agreement, from: payer.address }));
must(bRef.code === "NOT_EXPIRED", `unclaimed bond refund inside the claim period: ${bRef.code}`);
console.log("performance_bond: default confirmed before dueAt -> CONDITIONS_UNMET; after dueAt -> bond to payee; unclaimed bond refund -> NOT_EXPIRED until the claim period ends");
// vesting: after +740s only the first tranche is unlocked
const pv = await bal(payee.address);
await send(payee, await api<Step>("POST", `/agreements/${vIds[0]}/finalize`, { agreement: vest.tranches[0]!.agreement, from: payee.address }));
const v1 = await fails(api("POST", `/agreements/${vIds[1]}/finalize`, { agreement: vest.tranches[1]!.agreement, from: payee.address }));
must(v1.code === "CONDITIONS_UNMET", `tranche 2 early: ${v1.code}`);
must((await bal(payee.address)) - pv === 1_000_000n, "one tranche vested");
console.log("vesting: 1 approve + 3 creates; tranche 1 refused before unlock, paid after (+1 USDG); tranche 2 still CONDITIONS_UNMET");
// keeper: a fresh keeper indexes everything from chain data alone and acts on what is due
const ms = created.get("milestone")!; // notBefore passed, attestor not yet confirmed
await attest(a1, ms.id);
const dvp = created.get("delivery_vs_payment")!; // never confirmed; deadline passed above -> refund due
const keeper = new AgreementKeeper(pub as never, { engine: dep.AgreementEngine, factory: dep.SettlementFactory }, BigInt(dep.deployBlock ?? 0));
await keeper.sync();
const plan = await keeper.plan(clock);
const kinds = Object.fromEntries(plan.actions.map((x) => [x.id, x.kind]));
console.log(`keeper: tracked ${plan.tracked}, actionable ${plan.actions.length} (${plan.actions.map((x) => x.kind).join(", ")}), unrecoverable ${plan.unrecoverable.length}`);
must(plan.unrecoverable.length === 0, "every agreement recoverable from chain data");
must(kinds[dvp.id] === "refund", "keeper plans the expired refund");
must(!kinds[bondB] && !kinds[vIds[1]!] && !kinds[vIds[2]!], "keeper leaves the open bond and unvested tranches alone");
must(plan.actions.every((x) => !created.get("panel") || x.id !== created.get("panel")!.id), "closed agreements are not acted on");
const kAcct = fresh();
await wait(await W.sendTransaction({ to: kAcct.address, value: 10n ** 17n }));
const before2 = (await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payer.address] })) as bigint;
for (const x of plan.actions) {
  const r = await wait(await wallet(kAcct).sendTransaction({ to: x.to, data: x.data }));
  must(r.status === "success", `keeper ${x.kind} reverted`);
  keeper.settled(x.id);
}
const after2 = (await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [payer.address] })) as bigint;
const kBal = (await pub.readContract({ address: usdg, abi: Tok.abi, functionName: "balanceOf", args: [kAcct.address] })) as bigint;
console.log(`keeper sent ${plan.actions.length} txs: payer got back +${Number(after2 - before2) / 1e6} USDG, keeper received ${kBal} (gas only)`);
must(kBal === 0n, "keeper never receives funds");
const again = await keeper.plan(clock);
must(again.actions.length === 0, "nothing left to do");
console.log("agreements e2e ok");
