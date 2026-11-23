import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import type { Address, Hex } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import {
  acceptRequest,
  buildCounter,
  buildQuote,
  buildRevision,
  buildRfq,
  cancelRequest,
  checkQuote,
  CoordinationRelay,
  deriveCoordinationKey,
  EnvelopeError,
  hashTerms,
  keyRequest,
  linkRequest,
  open,
  openInvitation,
  openCounter,
  openQuote,
  randomCoordinationKey,
  readRequest,
  RelayError,
  seal,
  termsFor,
  type CoordinationKeyPair,
  type Signer,
} from "../src";

// Test fixtures only. Addresses are mainnet NVDA / USDG from the docs cache; amounts are example values.
const CHAIN = 46630;
const NVDA = "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC" as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const SIZE = 40n * 10n ** 18n; // example: 40 shares
const LIMIT = 7_000n * 10n ** 6n; // example: 7,000 USDG total

type Party = { s: Signer; key: CoordinationKeyPair };
const party = (): Party => {
  const acct = privateKeyToAccount(generatePrivateKey());
  return { s: { address: acct.address, signTypedData: (a) => acct.signTypedData(a as never) }, key: randomCoordinationKey() };
};

let t = 1_800_000_000;
let relay: CoordinationRelay;
let maker: Party, q1: Party, q2: Party, outsider: Party;

async function inbox(p: Party) {
  return relay.inbox(await readRequest(p.s, CHAIN, t));
}

async function openOne(limit?: bigint) {
  const { request, body } = await buildRfq(
    maker.s,
    CHAIN,
    {
      market: NVDA,
      side: "BUY",
      size: SIZE,
      limitPayAmount: limit,
      settlementAsset: USDG,
      ttlSeconds: 600,
      invitees: [q1, q2].map((p) => ({ address: p.s.address, publicKey: p.key.publicKey })),
    },
    t,
  );
  await relay.openRfq(request);
  return { request, body };
}

async function quote(p: Party, rfqId: Hex, pay: bigint) {
  const item = (await inbox(p)).find((i) => i.rfq.id === rfqId)!;
  const body = openInvitation(p.key, p.s.address, item);
  const terms = termsFor(item.rfq, BigInt(body.size), p.s.address, pay, t + 3600);
  const req = await buildQuote(p.s, CHAIN, item.rfq, maker.key.publicKey, terms, t + 300);
  await relay.submitQuote(req);
  return { req, terms };
}

beforeEach(() => {
  t = 1_800_000_000;
  relay = new CoordinationRelay({ chainIds: [CHAIN], now: () => t });
  [maker, q1, q2, outsider] = [party(), party(), party(), party()];
});

describe("envelopes", () => {
  it("round-trips and binds associated data", () => {
    const k = randomCoordinationKey();
    const aad = new TextEncoder().encode("header");
    const env = seal(k.publicKey, new TextEncoder().encode("secret size"), aad);
    expect(new TextDecoder().decode(open(k, env, aad))).toBe("secret size");
    expect(() => open(k, env, new TextEncoder().encode("other header"))).toThrow(EnvelopeError);
    expect(() => open(randomCoordinationKey(), env, aad)).toThrow(EnvelopeError);
    const flipped = (env.ciphertext.slice(0, -2) + (env.ciphertext.endsWith("00") ? "01" : "00")) as Hex;
    expect(() => open(k, { ...env, ciphertext: flipped }, aad)).toThrow(EnvelopeError);
  });

  it("rejects the all-zero (low-order) public key", () => {
    expect(() => seal(`0x${"00".repeat(32)}`, new Uint8Array([1]), new Uint8Array())).toThrow(EnvelopeError);
  });

  it("derives the same coordination key from the same wallet signature", async () => {
    const acct = privateKeyToAccount(generatePrivateKey());
    const s: Signer = { address: acct.address, signTypedData: (a) => acct.signTypedData(a as never) };
    const a = await deriveCoordinationKey(s, CHAIN);
    const b = await deriveCoordinationKey(s, CHAIN);
    expect(a.publicKey).toBe(b.publicKey);
    expect((await deriveCoordinationKey(s, 4663)).publicKey).not.toBe(a.publicKey);
  });
});

describe("commitment vector", () => {
  it("matches BilateralEscrow.hashTerms (contracts/test/CoordinationVector.t.sol)", () => {
    expect(
      hashTerms({
        buyer: "0x1111111111111111111111111111111111111111",
        seller: "0x2222222222222222222222222222222222222222",
        payToken: USDG,
        payAmount: "6900000000",
        deliverToken: NVDA,
        deliverAmount: "40000000000000000000",
        deadline: 1_800_003_600,
        salt: `0x${"00".repeat(31)}aa`,
      }),
    ).toBe("0x95d5477dcf6f5714ff65a4ffc24e805ad2581dfa8b595df76f3b17ff3f3b2b52");
  });
});

describe("relay", () => {
  it("runs open -> quote -> accept -> link without seeing plaintext", async () => {
    const { request, body } = await openOne(LIMIT);
    const id = request.rfq.id as Hex;
    const stored = JSON.stringify(relay.store.getRfq(id));
    expect(stored).not.toContain(SIZE.toString());

    const a = await quote(q1, id, 6_900n * 10n ** 6n);
    await quote(q2, id, 6_950n * 10n ** 6n);
    expect(JSON.stringify(relay.store.getRfq(id))).not.toContain("6900000000");

    const mine = (await inbox(maker)).find((i) => i.rfq.id === id)!;
    expect(mine.role).toBe("maker");
    expect(mine.rfq.status).toBe("QUOTING");
    expect(mine.quotes).toHaveLength(2);
    const opened = mine.quotes.map((q) => ({ q, b: openQuote(maker.key, q) }));
    for (const { q, b } of opened) expect(checkQuote(mine.rfq, body, q, b.terms, t)).toEqual([]);
    const best = opened.sort((x, y) => Number(BigInt(x.b.terms.payAmount) - BigInt(y.b.terms.payAmount)))[0]!;
    expect(best.q.sender).toBe(q1.s.address);
    expect(hashTerms(best.b.terms)).toBe(hashTerms(a.terms));

    await relay.accept(await acceptRequest(maker.s, CHAIN, id, best.q.quoteId as Hex, best.q.quoteCommitment as Hex));
    const winner = (await inbox(q1)).find((i) => i.rfq.id === id)!;
    const loser = (await inbox(q2)).find((i) => i.rfq.id === id)!;
    expect(winner.acceptedQuoteId).toBe(best.q.quoteId);
    expect(winner.termsHash).toBe(best.q.quoteCommitment);
    expect(loser.rfq.status).toBe("ACCEPTED");
    expect(loser.acceptedQuoteId).toBeUndefined();
    expect(loser.quotes.every((q) => q.sender === q2.s.address)).toBe(true);
    expect(loser.invitation?.recipient).toBe(q2.s.address);

    const sid = `0x${"ab".repeat(32)}` as Hex;
    await relay.linkSettlement(await linkRequest(q1.s, CHAIN, id, sid));
    expect((await inbox(maker))[0]!.settlementId).toBe(sid);
    expect((await inbox(maker))[0]!.rfq.status).toBe("READY_TO_FUND");
  });

  it("does not share the maker's limit with invitees", async () => {
    const { request } = await openOne(LIMIT);
    const item = (await inbox(q1)).find((i) => i.rfq.id === request.rfq.id)!;
    const body = openInvitation(q1.key, q1.s.address, item);
    expect(body.size).toBe(SIZE.toString());
    expect(body.limitPayAmount).toBeUndefined();
  });

  it("flags a quote that breaks the hidden limit", async () => {
    const { request, body } = await openOne(LIMIT);
    await quote(q1, request.rfq.id as Hex, LIMIT + 1n);
    const q = (await inbox(maker))[0]!.quotes[0]!;
    expect(checkQuote(request.rfq, body, q, openQuote(maker.key, q).terms, t)).toEqual(["price above limit"]);
  });

  it("rejects quotes from outsiders, forged signatures and replays", async () => {
    const { request } = await openOne();
    const id = request.rfq.id as Hex;
    const terms = termsFor(request.rfq, SIZE, outsider.s.address, 1n, t + 3600);
    const bad = await buildQuote(outsider.s, CHAIN, request.rfq, maker.key.publicKey, terms, t + 300);
    await expect(relay.submitQuote(bad)).rejects.toMatchObject({ status: 403 });

    const forged = await buildQuote(outsider.s, CHAIN, request.rfq, maker.key.publicKey, terms, t + 300);
    forged.quote.sender = q1.s.address;
    await expect(relay.submitQuote(forged)).rejects.toMatchObject({ status: 401 });

    const { req } = await quote(q1, id, 1n);
    await expect(relay.submitQuote(req)).rejects.toMatchObject({ status: 409 });
    await expect(relay.openRfq(request)).rejects.toMatchObject({ status: 409 });
  });

  it("rejects a tampered invitation list and a non-maker accept", async () => {
    const { request } = await buildRfq(
      maker.s,
      CHAIN,
      { market: NVDA, side: "SELL", size: SIZE, settlementAsset: USDG, ttlSeconds: 600, invitees: [{ address: q1.s.address, publicKey: q1.key.publicKey }] },
      t,
    );
    const tampered = { ...request, invitations: [...request.invitations, { ...request.invitations[0]!, recipient: outsider.s.address }] };
    await expect(relay.openRfq(tampered)).rejects.toMatchObject({ status: 401 });
    await relay.openRfq(request);
    const { req } = await quote(q1, request.rfq.id as Hex, 1n);
    const byQuoter = await acceptRequest(q1.s, CHAIN, request.rfq.id as Hex, req.quote.quoteId as Hex, req.quote.quoteCommitment as Hex);
    await expect(relay.accept(byQuoter)).rejects.toMatchObject({ status: 401 });
  });

  it("expires, and refuses quotes after expiry or cancel", async () => {
    const a = await openOne();
    await relay.cancel(await cancelRequest(maker.s, CHAIN, a.request.rfq.id as Hex));
    await expect(quote(q1, a.request.rfq.id as Hex, 1n)).rejects.toMatchObject({ status: 409 });

    const b = await openOne();
    t += 601;
    expect((await inbox(maker)).find((i) => i.rfq.id === b.request.rfq.id)!.rfq.status).toBe("EXPIRED");
  });

  it("keeps the inbox private and rejects stale reads", async () => {
    await openOne();
    expect(await inbox(outsider)).toEqual([]);
    const stale = await readRequest(maker.s, CHAIN, t - 1000);
    await expect(relay.inbox(stale)).rejects.toBeInstanceOf(RelayError);
    const wrongChain = await readRequest(maker.s, 4663, t);
    await expect(relay.inbox(wrongChain)).rejects.toMatchObject({ status: 400 });
  });

  it("registers keys only for the signer", async () => {
    const r = await keyRequest(maker.s, CHAIN, maker.key, t);
    await relay.registerKey(r);
    expect(relay.getKey(maker.s.address)?.publicKey).toBe(maker.key.publicKey);
    await expect(relay.registerKey({ ...r, owner: outsider.s.address })).rejects.toMatchObject({ status: 401 });
  });
});

describe("negotiation", () => {
  it("counters privately, revises to the counter, and only the revision can be accepted", async () => {
    const { request, body } = await openOne(LIMIT);
    const id = request.rfq.id as Hex;
    const first = await quote(q1, id, 7_200n * 10n ** 6n); // above the hidden limit
    await quote(q2, id, 7_300n * 10n ** 6n);

    // maker counters q1 at 6,950 USDG; the price is only inside the envelope
    const { request: creq } = await buildCounter(maker.s, CHAIN, first.req.quote, q1.key.publicKey, 6_950n * 10n ** 6n, t + 200, "meet me here");
    expect((await relay.counter(creq)).status).toBe("NEGOTIATING");
    expect(JSON.stringify(relay.store.getRfq(id))).not.toContain("6950000000");

    // q1 sees and opens it; q2 sees nothing
    const q1view = (await inbox(q1)).find((i) => i.rfq.id === id)!;
    expect(q1view.counters).toHaveLength(1);
    const cb = openCounter(q1.key, q1view.counters[0]!);
    expect(cb.payAmount).toBe((6_950n * 10n ** 6n).toString());
    expect(cb.note).toBe("meet me here");
    expect((await inbox(q2)).find((i) => i.rfq.id === id)!.counters).toEqual([]);
    expect(() => openCounter(q2.key, q1view.counters[0]!)).toThrow();

    // q1 revises to the countered price; the old quote is retired
    const terms = termsFor(q1view.rfq, BigInt(body.size), q1.s.address, BigInt(cb.payAmount), t + 3600);
    const rev = await buildRevision(q1.s, CHAIN, q1view.rfq, maker.key.publicKey, first.req.quote.quoteId as Hex, terms, t + 300);
    const rr = await relay.revise(rev);
    expect(rr.replaces).toBe(first.req.quote.quoteId);

    const mine = (await inbox(maker)).find((i) => i.rfq.id === id)!;
    expect(mine.replaced).toEqual([first.req.quote.quoteId]);
    const live = mine.quotes.filter((q) => !mine.replaced.includes(q.quoteId as Hex));
    expect(live).toHaveLength(2);
    const revised = openQuote(maker.key, live.find((q) => q.quoteId === rev.quote.quoteId)!);
    expect(checkQuote(mine.rfq, body, rev.quote, revised.terms, t)).toEqual([]);

    await expect(relay.accept(await acceptRequest(maker.s, CHAIN, id, first.req.quote.quoteId as Hex, first.req.quote.quoteCommitment as Hex))).rejects.toMatchObject({ status: 409 });
    await relay.accept(await acceptRequest(maker.s, CHAIN, id, rev.quote.quoteId as Hex, rev.quote.quoteCommitment as Hex));
    expect((await inbox(q1)).find((i) => i.rfq.id === id)!.acceptedQuoteId).toBe(rev.quote.quoteId);
  });

  it("rejects counters from non-makers, to the wrong party, and forged or replayed ones", async () => {
    const { request } = await openOne();
    const id = request.rfq.id as Hex;
    const a = await quote(q1, id, 1n);
    const byQuoter = await buildCounter(q2.s, CHAIN, a.req.quote, q1.key.publicKey, 2n, t + 200);
    await expect(relay.counter(byQuoter.request)).rejects.toMatchObject({ status: 403 });
    const ok = await buildCounter(maker.s, CHAIN, a.req.quote, q1.key.publicKey, 2n, t + 200);
    await expect(relay.counter({ ...ok.request, counter: { ...ok.request.counter, recipient: q2.s.address } })).rejects.toMatchObject({ status: 400 });
    await expect(relay.counter({ ...ok.request, counter: { ...ok.request.counter, expiresAt: t + 201 } })).rejects.toMatchObject({ status: 401 });
    await relay.counter(ok.request);
    await expect(relay.counter(ok.request)).rejects.toMatchObject({ status: 409 });
    const late = await buildCounter(maker.s, CHAIN, a.req.quote, q1.key.publicKey, 2n, t + 601);
    await expect(relay.counter(late.request)).rejects.toMatchObject({ status: 400 });
  });

  it("only the quoter can revise, once per quote, and never after acceptance", async () => {
    const { request } = await openOne();
    const id = request.rfq.id as Hex;
    const item = (await inbox(q1)).find((i) => i.rfq.id === id)!;
    const a = await quote(q1, id, 5n);
    const terms = termsFor(item.rfq, SIZE, q1.s.address, 4n, t + 3600);
    const stolen = await buildRevision(q2.s, CHAIN, item.rfq, maker.key.publicKey, a.req.quote.quoteId as Hex, { ...terms, seller: q2.s.address }, t + 300);
    await expect(relay.revise(stolen)).rejects.toMatchObject({ status: 403 });
    const forged = await buildRevision(q1.s, CHAIN, item.rfq, maker.key.publicKey, a.req.quote.quoteId as Hex, terms, t + 300);
    await expect(relay.revise({ ...forged, replaces: `0x${"ee".repeat(32)}` })).rejects.toMatchObject({ status: 404 });
    const sigByOther = await buildRevision(q1.s, CHAIN, item.rfq, maker.key.publicKey, a.req.quote.quoteId as Hex, terms, t + 300);
    const other = await buildRevision(q2.s, CHAIN, item.rfq, maker.key.publicKey, a.req.quote.quoteId as Hex, terms, t + 300);
    await expect(relay.revise({ ...sigByOther, signature: other.signature })).rejects.toMatchObject({ status: 401 });
    // a failed revision must not retire the old quote
    expect((await inbox(maker)).find((i) => i.rfq.id === id)!.replaced).toEqual([]);

    const r1 = await relay.revise(forged);
    await expect(relay.revise(await buildRevision(q1.s, CHAIN, item.rfq, maker.key.publicKey, a.req.quote.quoteId as Hex, terms, t + 300))).rejects.toMatchObject({ status: 409 });
    await relay.accept(await acceptRequest(maker.s, CHAIN, id, r1.quoteId as Hex, forged.quote.quoteCommitment as Hex));
    await expect(relay.revise(await buildRevision(q1.s, CHAIN, item.rfq, maker.key.publicKey, r1.quoteId as Hex, terms, t + 300))).rejects.toMatchObject({ status: 409 });
  });
});
