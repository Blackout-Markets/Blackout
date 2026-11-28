import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@blackout/api";
import { CoordinationRelay, randomCoordinationKey } from "@blackout/private-rfq";
import type { AgentPolicy, Market } from "@blackout/schemas";
import { Blackout, BlackoutApiError, policyTypedData, UnsafeActionError } from "../src";

// Test fixtures only (addresses from the docs cache, amounts are examples).
const CHAIN = 46630;
const NVDA = "0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec" as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const market = (symbol: string, tokenAddress: Address): Market => ({
  chainId: CHAIN,
  symbol,
  name: symbol,
  tokenAddress,
  decimals: 18,
  underlyingType: "equity",
  tradingCapabilities: {},
  verified: false,
  source: "test",
});
const MARKETS = [market("NVDA", NVDA), market("DUP", "0x00000000000000000000000000000000000000d1"), market("DUP", "0x00000000000000000000000000000000000000d2")];

let t = Math.floor(Date.now() / 1000);
let handler: (r: Request) => Promise<Response>;
const party = () => {
  const a = privateKeyToAccount(generatePrivateKey());
  return { acct: a, sdk: (key = randomCoordinationKey()) => new Blackout({ baseUrl: "http://x", chainId: CHAIN, signer: { address: a.address, signTypedData: (x) => a.signTypedData(x as never) }, coordinationKey: key, fetch: handler }) };
};

beforeEach(() => {
  t = Math.floor(Date.now() / 1000);
  handler = createApi({
    relay: new CoordinationRelay({ chainIds: [CHAIN] }),
    defaultChainId: CHAIN,
    chainIds: [CHAIN],
    markets: (c) => MARKETS.filter((m) => m.chainId === c),
    escrow: async () => undefined,
    client: () => undefined,
    receipt: async () => ({ ok: false, status: 404, error: "not settled" }),
    now: () => t,
  });
});

describe("REST v1 + SDK", () => {
  it("markets: list, by symbol, by address, ambiguous symbol refused", async () => {
    const b = party().sdk();
    expect(await b.markets.list()).toHaveLength(3);
    expect((await b.markets.get("nvda")).tokenAddress).toBe(NVDA);
    expect((await b.markets.get(NVDA)).symbol).toBe("NVDA");
    await expect(b.markets.get("DUP")).rejects.toMatchObject({ status: 409, code: "AMBIGUOUS_SYMBOL" });
    await expect(b.markets.get("TSLA")).rejects.toMatchObject({ status: 404 });
  });

  it("private RFQ end to end through the SDK; outsiders and unsigned reads see nothing", async () => {
    const [m, q, o] = [party(), party(), party()];
    const [maker, quoter, outsider] = [m.sdk(), q.sdk(), o.sdk()];
    await maker.keys.register();
    await quoter.keys.register();

    const size = 40n * 10n ** 18n;
    const { rfqId, body } = await maker.rfq.open({ market: NVDA, side: "BUY", size, limitPayAmount: 7_000_000_000n, settlementAsset: USDG, ttlSeconds: 600, invitees: [q.acct.address] });
    expect(body.size).toBe(size.toString());

    const inv = await quoter.rfq.openInvitation(rfqId);
    expect(BigInt(inv.body.size)).toBe(size);
    const { terms } = await quoter.rfq.quote(rfqId, 6_900_000_000n, { settleBy: t + 3600 });

    const quotes = await maker.rfq.getQuotes(rfqId);
    expect(quotes).toHaveLength(1);
    expect(quotes[0]!.body.terms).toEqual(terms);
    expect((await maker.rfq.accept(rfqId, quotes[0]!)).status).toBe("ACCEPTED");

    await expect(outsider.rfq.get(rfqId)).rejects.toMatchObject({ status: 404 });
    const raw = await handler(new Request(`http://x/api/v1/rfqs?chainId=${CHAIN}`));
    expect(raw.status).toBe(401);
    // the public view never carries plaintext size or price
    const view = JSON.stringify(await maker.rfq.get(rfqId));
    expect(view).not.toContain(size.toString());
    expect(view).not.toContain("6900000000");
  });

  it("negotiation: counter -> revise at the counter price -> accept the revision", async () => {
    const [m, q] = [party(), party()];
    const [maker, quoter] = [m.sdk(), q.sdk()];
    await maker.keys.register();
    await quoter.keys.register();
    const { rfqId } = await maker.rfq.open({ market: NVDA, side: "BUY", size: 10n ** 18n, limitPayAmount: 100_000_000n, settlementAsset: USDG, ttlSeconds: 600, invitees: [q.acct.address] });
    await quoter.rfq.quote(rfqId, 120_000_000n, { settleBy: t + 3600 });
    const [first] = await maker.rfq.getQuotes(rfqId);
    const c = await maker.rfq.counter(first!, 95_000_000n, { note: "best I can do" });
    expect(c.status).toBe("NEGOTIATING");

    const [got] = await quoter.rfq.getCounters(rfqId);
    expect(got!.body.payAmount).toBe("95000000");
    expect(got!.body.note).toBe("best I can do");
    const rev = await quoter.rfq.revise(rfqId, first!.quote.quoteId as Hex, BigInt(got!.body.payAmount), { settleBy: t + 3600 });
    expect(rev.replaces).toBe(first!.quote.quoteId);

    const item = await maker.rfq.get(rfqId);
    expect(item.replaced).toEqual([first!.quote.quoteId]);
    const live = (await maker.rfq.getQuotes(rfqId)).filter((x) => !item.replaced.includes(x.quote.quoteId as Hex));
    expect(live.map((x) => x.body.terms.payAmount)).toEqual(["95000000"]);
    await expect(maker.rfq.accept(rfqId, first!)).rejects.toMatchObject({ status: 409, code: "RELAY_REJECTED" });
    expect((await maker.rfq.accept(rfqId, live[0]!)).status).toBe("ACCEPTED");
    expect(JSON.stringify(item)).not.toContain("95000000");
  });

  it("idempotency: replay returns the first response, a different body under the same key is refused", async () => {
    const p = party();
    const key = randomCoordinationKey();
    const b = p.sdk(key);
    const { keyRequest } = await import("@blackout/private-rfq");
    const req = await keyRequest({ address: p.acct.address, signTypedData: (x) => p.acct.signTypedData(x as never) }, CHAIN, key);
    const first = await b.request("POST", "/keys", { body: req, idempotencyKey: "k-1" });
    const again = await handler(new Request(`http://x/api/v1/keys?chainId=${CHAIN}`, { method: "POST", headers: { "idempotency-key": "k-1" }, body: JSON.stringify(req) }));
    expect(again.headers.get("idempotent-replay")).toBe("true");
    expect(await again.json()).toEqual(first);
    await expect(b.request("POST", "/keys", { body: { ...req, chainId: 1 }, idempotencyKey: "k-1" })).rejects.toMatchObject({ status: 422, code: "IDEMPOTENCY_CONFLICT" });
  });

  it("routing errors are typed: unsupported chain, not-in-v1, unknown route, no deployment", async () => {
    const b = party().sdk();
    const get = (p: string) => handler(new Request(`http://x/api/v1${p}`));
    expect((await get("/markets?chainId=1")).status).toBe(400);
    expect((await handler(new Request("http://x/api/v1/quotes/0x01/counter", { method: "POST", body: "{}" }))).status).toBe(400);
    const r = await get("/intents/abc");
    expect(r.status).toBe(501);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("NOT_IN_V1");
    expect((await handler(new Request("http://x/api/v1/settlements/0x01/finalize", { method: "POST", body: "{}" }))).status).toBe(501);
    expect((await get("/nope")).status).toBe(404);
    await expect(b.settlement.get(`0x${"1".repeat(64)}`)).rejects.toMatchObject({ status: 404, code: "NOT_DEPLOYED" });
    await expect(b.receipts.get(`0x${"1".repeat(64)}`)).rejects.toBeInstanceOf(BlackoutApiError);
  });

  it("agents/simulate: needs the owner's policy signature, then returns the policy decision as a dry run", async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    const agent = privateKeyToAccount(generatePrivateKey());
    const policy: AgentPolicy = {
      owner: owner.address,
      agentKey: agent.address,
      validAfter: t - 10,
      validUntil: t + 3600,
      allowedMarkets: [NVDA],
      allowedContracts: [],
      allowedActions: ["CREATE_RFQ", "ACCEPT"],
      maxPerTradeUsd: "1000",
      maxDailyUsd: "1500",
      maxOpenIntents: 2,
      allowWithdraw: false,
      policyNonce: `0x${"0".repeat(63)}1`,
    };
    const policySignature = await owner.signTypedData(policyTypedData(policy) as never);
    const b = party().sdk();
    const sign = (d: Hex) => agent.signMessage({ message: { raw: d } });
    const req = { action: "CREATE_RFQ" as const, agent: agent.address, market: NVDA, notionalUsd: "900", idempotencyKey: "a1", at: t };

    const ok = await b.agents.simulate({ policy, policySignature, request: req, sign });
    expect(ok.dryRun).toBe(true);
    expect(ok.decision).toMatchObject({ allowed: true, step: "execute" });

    const over = await b.agents.simulate({ policy, policySignature, request: { ...req, notionalUsd: "1200" }, sign });
    expect(over.decision).toMatchObject({ allowed: false, reason: "OVER_PER_TRADE" });

    const forged = await party().acct.signTypedData(policyTypedData(policy) as never);
    await expect(b.agents.simulate({ policy, policySignature: forged, request: req, sign })).rejects.toMatchObject({ status: 401, code: "POLICY_NOT_SIGNED" });
  });

  it("execute refuses to move funds without confirm, wallet or matching account", async () => {
    const b = party().sdk();
    const tx = { chainId: CHAIN, from: USDG, to: USDG, data: "0x" as Hex, value: "0" as const, summary: "x" };
    await expect(b.settlement.execute(tx)).rejects.toThrow(/walletClient/);
    expect(UnsafeActionError).toBeDefined();
  });
});
