import { EncryptedQuote, RFQ, type Address, type Bytes32 } from "@blackout/schemas";
import { z } from "zod";
import { encodeAbiParameters, keccak256, toBytes, type Hex, type TypedDataDomain } from "viem";

/**
 * Private Coordination wire protocol (brief §8.4, §8.5, §21).
 *
 * What is public to the relay: who opened an RFQ, which market and side, who was invited, when it expires,
 * and keccak commitments. What only the parties see: size, limit, and the full quote terms, which travel
 * as envelopes (crypto.ts) addressed to one recipient each.
 *
 * Settlement is still T1: the accepted quote's `quoteCommitment` is exactly `BilateralEscrow.hashTerms(terms)`,
 * and terms become public calldata when the escrow is created. This is Private Coordination, not shielded
 * settlement (that is M3).
 */

export const COORDINATION_VERSION = "1";

export function coordinationDomain(chainId: number): TypedDataDomain {
  return { name: "BLACKOUT Coordination", version: COORDINATION_VERSION, chainId };
}

export const SIDE_CODE = { BUY: 0, SELL: 1 } as const;
const ZERO32 = `0x${"00".repeat(32)}` as Bytes32;

/** BilateralEscrow.Terms, field for field (contracts/src/BilateralEscrow.sol). Amounts are base-unit strings. */
export const EscrowTerms = z
  .object({
    buyer: z.string(),
    seller: z.string(),
    payToken: z.string(),
    payAmount: z.string().regex(/^\d+$/),
    deliverToken: z.string(),
    deliverAmount: z.string().regex(/^\d+$/),
    deadline: z.number().int().positive(),
    salt: z.string(),
  })
  .strict();
export type EscrowTerms = {
  buyer: Address;
  seller: Address;
  payToken: Address;
  payAmount: string;
  deliverToken: Address;
  deliverAmount: string;
  deadline: number;
  salt: Bytes32;
};

const TERMS_ABI = [
  {
    type: "tuple",
    components: [
      { name: "buyer", type: "address" },
      { name: "seller", type: "address" },
      { name: "payToken", type: "address" },
      { name: "payAmount", type: "uint256" },
      { name: "deliverToken", type: "address" },
      { name: "deliverAmount", type: "uint256" },
      { name: "deadline", type: "uint64" },
      { name: "salt", type: "bytes32" },
    ],
  },
] as const;

/** Same bytes as `keccak256(abi.encode(t))` in BilateralEscrow.hashTerms. */
export function hashTerms(t: EscrowTerms): Bytes32 {
  return keccak256(
    encodeAbiParameters(TERMS_ABI, [
      {
        ...t,
        payAmount: BigInt(t.payAmount),
        deliverAmount: BigInt(t.deliverAmount),
        deadline: BigInt(t.deadline),
      },
    ]),
  );
}

export function termsTuple(t: EscrowTerms) {
  return {
    ...t,
    payAmount: BigInt(t.payAmount),
    deliverAmount: BigInt(t.deliverAmount),
    deadline: BigInt(t.deadline),
  };
}

/** Hiding commitment to an amount: keccak256(abi.encode(domainTag, amount, salt)). */
export function commitAmount(tag: "size" | "limit", amount: bigint, salt: Bytes32): Bytes32 {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "bytes32" }],
      [keccak256(toBytes(`blackout/${tag}/v1`)), amount, salt],
    ),
  );
}

// ---------- plaintext bodies (only ever inside envelopes) ----------

/** What invitees decrypt. `limitPayAmount` is the maker's worst acceptable total in settlement-asset units. */
export const RfqBody = z
  .object({
    rfqId: z.string(),
    size: z.string().regex(/^\d+$/),
    sizeSalt: z.string(),
    limitPayAmount: z.string().regex(/^\d+$/).optional(),
    limitSalt: z.string().optional(),
    note: z.string().max(280).optional(),
  })
  .strict();
export type RfqBody = z.infer<typeof RfqBody>;

/** What the maker decrypts from a quote. */
export const QuoteBody = z.object({ rfqId: z.string(), quoteId: z.string(), terms: EscrowTerms }).strict();
export type QuoteBody = { rfqId: Bytes32; quoteId: Bytes32; terms: EscrowTerms };

// ---------- signed messages ----------

export const RFQ_TYPES = {
  OpenRfq: [
    { name: "id", type: "bytes32" },
    { name: "maker", type: "address" },
    { name: "market", type: "address" },
    { name: "side", type: "uint8" },
    { name: "sizeCommitment", type: "bytes32" },
    { name: "limitCommitment", type: "bytes32" },
    { name: "settlementAsset", type: "address" },
    { name: "createdAt", type: "uint64" },
    { name: "expiresAt", type: "uint64" },
    { name: "invitationsHash", type: "bytes32" },
  ],
} as const;

export const QUOTE_TYPES = {
  Quote: [
    { name: "quoteId", type: "bytes32" },
    { name: "rfqId", type: "bytes32" },
    { name: "sender", type: "address" },
    { name: "recipient", type: "address" },
    { name: "quoteCommitment", type: "bytes32" },
    { name: "ciphertextHash", type: "bytes32" },
    { name: "expiresAt", type: "uint64" },
  ],
} as const;

export const ACCEPT_TYPES = {
  Accept: [
    { name: "rfqId", type: "bytes32" },
    { name: "quoteId", type: "bytes32" },
    { name: "termsHash", type: "bytes32" },
  ],
} as const;

export const CANCEL_TYPES = { Cancel: [{ name: "rfqId", type: "bytes32" }] } as const;

export const LINK_TYPES = {
  LinkSettlement: [
    { name: "rfqId", type: "bytes32" },
    { name: "settlementId", type: "bytes32" },
  ],
} as const;

/** Maker -> quoter: a counter price on one quote. The price travels only inside the envelope. */
export const COUNTER_TYPES = {
  Counter: [
    { name: "counterId", type: "bytes32" },
    { name: "rfqId", type: "bytes32" },
    { name: "quoteId", type: "bytes32" },
    { name: "recipient", type: "address" },
    { name: "ciphertextHash", type: "bytes32" },
    { name: "expiresAt", type: "uint64" },
  ],
} as const;

/** Quoter: the new quote `quoteId` replaces its earlier quote `replaces` (both on `rfqId`). */
export const REVISE_TYPES = {
  Revise: [
    { name: "rfqId", type: "bytes32" },
    { name: "replaces", type: "bytes32" },
    { name: "quoteId", type: "bytes32" },
  ],
} as const;

export const KEY_TYPES = {
  CoordinationKey: [
    { name: "owner", type: "address" },
    { name: "publicKey", type: "bytes32" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

export const READ_TYPES = {
  ReadInbox: [
    { name: "reader", type: "address" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

/** Fixed message the wallet signs to derive its X25519 coordination key. Never sent to the relay. */
export const DERIVE_TYPES = {
  DeriveCoordinationKey: [
    { name: "owner", type: "address" },
    { name: "purpose", type: "string" },
  ],
} as const;
export const DERIVE_PURPOSE = "Derive my BLACKOUT coordination key. Sign only on a BLACKOUT origin.";

// ---------- wire objects ----------

const Hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const HexStr = z.string().regex(/^0x([0-9a-fA-F]{2})*$/);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const Invitation = z
  .object({ recipient: Addr, ephemeralPublicKey: Hex32, ciphertext: HexStr.max(2 + 2 * 4096) })
  .strict();
export type Invitation = { recipient: Address; ephemeralPublicKey: Hex; ciphertext: Hex };

export const OpenRfqRequest = z
  .object({ chainId: z.number().int(), rfq: RFQ, invitations: z.array(Invitation).min(1).max(20), signature: HexStr })
  .strict();
export type OpenRfqRequest = z.infer<typeof OpenRfqRequest>;

export const QuoteRequest = z.object({ chainId: z.number().int(), quote: EncryptedQuote }).strict();
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export const AcceptRequest = z
  .object({ chainId: z.number().int(), rfqId: Hex32, quoteId: Hex32, termsHash: Hex32, signature: HexStr })
  .strict();
export type AcceptRequest = z.infer<typeof AcceptRequest>;

export const CancelRequest = z.object({ chainId: z.number().int(), rfqId: Hex32, signature: HexStr }).strict();
export type CancelRequest = z.infer<typeof CancelRequest>;

export const LinkRequest = z
  .object({ chainId: z.number().int(), rfqId: Hex32, settlementId: Hex32, by: Addr, signature: HexStr })
  .strict();
export type LinkRequest = z.infer<typeof LinkRequest>;

/** What the quoter decrypts from a counter: the total the maker would accept for the full size. */
export const CounterBody = z
  .object({ rfqId: z.string(), quoteId: z.string(), counterId: z.string(), payAmount: z.string().regex(/^\d+$/), note: z.string().max(280).optional() })
  .strict();
export type CounterBody = z.infer<typeof CounterBody>;

export const EncryptedCounter = z
  .object({
    counterId: Hex32,
    rfqId: Hex32,
    quoteId: Hex32,
    sender: Addr,
    recipient: Addr,
    ephemeralPublicKey: Hex32,
    ciphertext: HexStr.max(2 + 2 * 2048),
    expiresAt: z.number().int(),
    signature: HexStr,
  })
  .strict();
export type EncryptedCounter = { counterId: Hex; rfqId: Hex; quoteId: Hex; sender: Address; recipient: Address; ephemeralPublicKey: Hex; ciphertext: Hex; expiresAt: number; signature: Hex };

export const CounterRequest = z.object({ chainId: z.number().int(), counter: EncryptedCounter }).strict();
export type CounterRequest = z.infer<typeof CounterRequest>;

export const ReviseRequest = z.object({ chainId: z.number().int(), replaces: Hex32, quote: EncryptedQuote, signature: HexStr }).strict();
export type ReviseRequest = z.infer<typeof ReviseRequest>;

export const KeyRequest = z
  .object({
    chainId: z.number().int(),
    owner: Addr,
    publicKey: Hex32,
    issuedAt: z.number().int(),
    signature: HexStr,
  })
  .strict();
export type KeyRequest = z.infer<typeof KeyRequest>;

export const ReadRequest = z
  .object({ chainId: z.number().int(), reader: Addr, issuedAt: z.number().int(), signature: HexStr })
  .strict();
export type ReadRequest = z.infer<typeof ReadRequest>;

// ---------- associated data / hashes ----------

export function invitationsHash(invitations: Invitation[]): Bytes32 {
  return keccak256(
    encodeAbiParameters(
      [{ type: "address[]" }, { type: "bytes32[]" }],
      [invitations.map((i) => i.recipient), invitations.map((i) => keccak256(i.ciphertext))],
    ),
  );
}

/** AAD for an RFQ invitation: binds the envelope to this RFQ's public header and recipient. */
export function rfqAad(rfq: Pick<RFQ, "id" | "maker" | "sizeCommitment" | "expiresAt">, recipient: Address): Uint8Array {
  return toBytes(
    encodeAbiParameters(
      [{ type: "string" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "uint64" }],
      ["blackout/rfq/v1", rfq.id as Bytes32, rfq.maker as Address, recipient, rfq.sizeCommitment as Bytes32, BigInt(rfq.expiresAt)],
    ),
  );
}

/** AAD for a quote envelope. */
export function quoteAad(
  q: Pick<EncryptedQuote, "quoteId" | "rfqId" | "sender" | "recipient" | "quoteCommitment" | "expiresAt">,
): Uint8Array {
  return toBytes(
    encodeAbiParameters(
      [
        { type: "string" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "address" },
        { type: "address" },
        { type: "bytes32" },
        { type: "uint64" },
      ],
      [
        "blackout/quote/v1",
        q.quoteId as Bytes32,
        q.rfqId as Bytes32,
        q.sender as Address,
        q.recipient as Address,
        q.quoteCommitment as Bytes32,
        BigInt(q.expiresAt),
      ],
    ),
  );
}

export function openRfqMessage(rfq: RFQ, invitations: Invitation[]) {
  return {
    id: rfq.id as Bytes32,
    maker: rfq.maker as Address,
    market: rfq.marketAddress as Address,
    side: SIDE_CODE[rfq.side],
    sizeCommitment: rfq.sizeCommitment as Bytes32,
    limitCommitment: (rfq.limitCommitment ?? ZERO32) as Bytes32,
    settlementAsset: rfq.settlementAsset as Address,
    createdAt: BigInt(rfq.createdAt),
    expiresAt: BigInt(rfq.expiresAt),
    invitationsHash: invitationsHash(invitations),
  };
}

export function quoteMessage(q: EncryptedQuote) {
  return {
    quoteId: q.quoteId as Bytes32,
    rfqId: q.rfqId as Bytes32,
    sender: q.sender as Address,
    recipient: q.recipient as Address,
    quoteCommitment: q.quoteCommitment as Bytes32,
    ciphertextHash: keccak256(q.ciphertext as Hex),
    expiresAt: BigInt(q.expiresAt),
  };
}

/** AAD for a counter envelope: binds it to the quote, both parties and the expiry. */
export function counterAad(c: Pick<EncryptedCounter, "counterId" | "rfqId" | "quoteId" | "sender" | "recipient" | "expiresAt">): Uint8Array {
  return toBytes(
    encodeAbiParameters(
      [{ type: "string" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "uint64" }],
      ["blackout/counter/v1", c.counterId, c.rfqId, c.quoteId, c.sender, c.recipient, BigInt(c.expiresAt)],
    ),
  );
}

export function counterMessage(c: EncryptedCounter) {
  return {
    counterId: c.counterId,
    rfqId: c.rfqId,
    quoteId: c.quoteId,
    recipient: c.recipient,
    ciphertextHash: keccak256(c.ciphertext),
    expiresAt: BigInt(c.expiresAt),
  };
}

// ---------- client-side checks ----------

export type QuoteProblem =
  | "commitment does not match terms"
  | "wrong buyer or seller"
  | "wrong market token"
  | "wrong settlement asset"
  | "size differs from request"
  | "price above limit"
  | "price below limit"
  | "escrow deadline already passed";

/**
 * Run by the maker after opening a quote envelope. The relay cannot do this: it never sees terms.
 * BUY RFQ: maker is buyer, receives `size` of the market token and pays at most the limit.
 * SELL RFQ: maker is seller, delivers `size` and receives at least the limit.
 */
export function checkQuote(rfq: RFQ, body: RfqBody, quote: EncryptedQuote, t: EscrowTerms, now: number): QuoteProblem[] {
  const out: QuoteProblem[] = [];
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (hashTerms(t) !== quote.quoteCommitment) out.push("commitment does not match terms");
  const buy = rfq.side === "BUY";
  const [makerSide, quoterSide] = buy ? [t.buyer, t.seller] : [t.seller, t.buyer];
  if (!eq(makerSide, rfq.maker) || !eq(quoterSide, quote.sender)) out.push("wrong buyer or seller");
  if (!eq(t.deliverToken, rfq.marketAddress)) out.push("wrong market token");
  if (!eq(t.payToken, rfq.settlementAsset)) out.push("wrong settlement asset");
  if (t.deliverAmount !== body.size) out.push("size differs from request");
  if (body.limitPayAmount !== undefined) {
    const pay = BigInt(t.payAmount);
    const lim = BigInt(body.limitPayAmount);
    if (buy && pay > lim) out.push("price above limit");
    if (!buy && pay < lim) out.push("price below limit");
  }
  if (t.deadline <= now) out.push("escrow deadline already passed");
  return out;
}
