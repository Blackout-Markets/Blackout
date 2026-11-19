import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import type { Address, Hex } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import {
  acceptRequest,
  buildQuote,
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
