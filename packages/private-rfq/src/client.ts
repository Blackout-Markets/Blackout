import { RFQ, type Address, type Bytes32, type EncryptedQuote, type Side } from "@blackout/schemas";
import type { Hex } from "viem";
import { openJson, randomSalt, sealJson, type CoordinationKeyPair, coordinationKeyFromSignature } from "./crypto";
import {
  ACCEPT_TYPES,
  CANCEL_TYPES,
  commitAmount,
  coordinationDomain,
  DERIVE_PURPOSE,
  DERIVE_TYPES,
  hashTerms,
  KEY_TYPES,
  LINK_TYPES,
  openRfqMessage,
  QUOTE_TYPES,
  quoteAad,
  QuoteBody,
  quoteMessage,
  READ_TYPES,
  RFQ_TYPES,
  rfqAad,
  RfqBody,
  type AcceptRequest,
  type CancelRequest,
  type EscrowTerms,
  type Invitation,
  type KeyRequest,
  type LinkRequest,
  type OpenRfqRequest,
  type QuoteRequest,
  type ReadRequest,
} from "./protocol";
import type { InboxItem } from "./relay";

/**
 * Client side of Private Coordination. Works with any signer exposing `signTypedData` (a viem local account,
 * a wallet client bound to an account, or an agent session key), so the web app, SDK and MCP share one path.
 */
export type Signer = {
  address: Address;
  signTypedData: (args: {
    domain: ReturnType<typeof coordinationDomain>;
    types: Record<string, readonly { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
  }) => Promise<Hex>;
};

const nowSec = () => Math.floor(Date.now() / 1000);

async function sign(s: Signer, chainId: number, types: Record<string, readonly { name: string; type: string }[]>, primaryType: string, message: Record<string, unknown>) {
  return s.signTypedData({ domain: coordinationDomain(chainId), types, primaryType, message });
}

export async function deriveCoordinationKey(s: Signer, chainId: number): Promise<CoordinationKeyPair> {
  const sig = await sign(s, chainId, DERIVE_TYPES, "DeriveCoordinationKey", { owner: s.address, purpose: DERIVE_PURPOSE });
  return coordinationKeyFromSignature(sig, s.address);
}

export async function keyRequest(s: Signer, chainId: number, key: CoordinationKeyPair, now = nowSec()): Promise<KeyRequest> {
  const message = { owner: s.address, publicKey: key.publicKey, issuedAt: BigInt(now) };
  return { chainId, owner: s.address, publicKey: key.publicKey, issuedAt: now, signature: await sign(s, chainId, KEY_TYPES, "CoordinationKey", message) };
}

export async function readRequest(s: Signer, chainId: number, now = nowSec()): Promise<ReadRequest> {
  const signature = await sign(s, chainId, READ_TYPES, "ReadInbox", { reader: s.address, issuedAt: BigInt(now) });
  return { chainId, reader: s.address, issuedAt: now, signature };
}

export type NewRfq = {
  market: Address;
  side: Side;
  /** Base units of the market token. */
  size: bigint;
  /** Worst acceptable total in settlement-asset base units (max for BUY, min for SELL). */
  limitPayAmount?: bigint;
  settlementAsset: Address;
  ttlSeconds: number;
  invitees: { address: Address; publicKey: Hex }[];
  note?: string;
};

/** Returns the signed relay request plus the plaintext body, which the maker keeps locally. */
export async function buildRfq(s: Signer, chainId: number, n: NewRfq, now = nowSec()): Promise<{ request: OpenRfqRequest; body: RfqBody }> {
  const id = randomSalt() as Bytes32;
  const sizeSalt = randomSalt() as Bytes32;
  const limitSalt = n.limitPayAmount !== undefined ? (randomSalt() as Bytes32) : undefined;
  const rfq = RFQ.parse({
    id,
    marketAddress: n.market,
    maker: s.address,
    side: n.side,
    sizeCommitment: commitAmount("size", n.size, sizeSalt),
    ...(n.limitPayAmount !== undefined && limitSalt ? { limitCommitment: commitAmount("limit", n.limitPayAmount, limitSalt) } : {}),
    settlementAsset: n.settlementAsset,
    createdAt: now,
    expiresAt: now + n.ttlSeconds,
    requiredProofs: [],
    privacyMode: "PRIVATE_COORDINATION",
    status: "OPEN",
  });
  const body: RfqBody = {
    rfqId: id,
    size: n.size.toString(),
    sizeSalt,
    ...(n.limitPayAmount !== undefined ? { limitPayAmount: n.limitPayAmount.toString(), limitSalt } : {}),
    ...(n.note ? { note: n.note } : {}),
  };
  // Invitees learn size, and the limit only if the maker chose to share it (default: share size only).
  const shared: RfqBody = { rfqId: id, size: body.size, sizeSalt, ...(n.note ? { note: n.note } : {}) };
  const invitations: Invitation[] = n.invitees.map((i) => ({ recipient: i.address, ...sealJson(i.publicKey, shared, rfqAad(rfq, i.address)) }));
  const signature = await sign(s, chainId, RFQ_TYPES, "OpenRfq", openRfqMessage(rfq, invitations));
  return { request: { chainId, rfq, invitations, signature }, body };
}

export class CommitmentMismatch extends Error {}

/** Invitee side: decrypt the invitation and check it against the public size commitment. */
export function openInvitation(me: CoordinationKeyPair, reader: Address, item: InboxItem): RfqBody {
  if (!item.invitation) throw new Error("no invitation for this reader");
  const body = RfqBody.parse(openJson(me, item.invitation, rfqAad(item.rfq, reader)));
  if (body.rfqId.toLowerCase() !== item.rfq.id.toLowerCase()) throw new CommitmentMismatch("invitation is for another rfq");
  if (commitAmount("size", BigInt(body.size), body.sizeSalt as Bytes32) !== item.rfq.sizeCommitment)
    throw new CommitmentMismatch("size does not open the public commitment");
  return body;
}

/** Escrow terms for a quote on `rfq` at a total price of `payAmount` settlement-asset units. */
export function termsFor(rfq: RFQ, size: bigint, quoter: Address, payAmount: bigint, deadline: number): EscrowTerms {
  const buy = rfq.side === "BUY";
  return {
    buyer: (buy ? rfq.maker : quoter) as Address,
    seller: (buy ? quoter : rfq.maker) as Address,
    payToken: rfq.settlementAsset as Address,
    payAmount: payAmount.toString(),
    deliverToken: rfq.marketAddress as Address,
    deliverAmount: size.toString(),
    deadline,
    salt: randomSalt() as Bytes32,
  };
}

export async function buildQuote(
  s: Signer,
  chainId: number,
  rfq: RFQ,
  makerPublicKey: Hex,
  terms: EscrowTerms,
  expiresAt: number,
): Promise<QuoteRequest> {
  const quoteId = randomSalt() as Bytes32;
  const header = {
    quoteId,
    rfqId: rfq.id,
    sender: s.address,
    recipient: rfq.maker,
    quoteCommitment: hashTerms(terms),
    expiresAt,
  };
  const body: QuoteBody = { rfqId: rfq.id as Bytes32, quoteId, terms };
  const env = sealJson(makerPublicKey, body, quoteAad(header));
  const unsigned = { ...header, ciphertext: env.ciphertext, ephemeralPublicKey: env.ephemeralPublicKey, signature: "0x" };
  const signature = await sign(s, chainId, QUOTE_TYPES, "Quote", quoteMessage(unsigned as EncryptedQuote));
  return { chainId, quote: { ...unsigned, signature } as EncryptedQuote };
}

/** Maker side: decrypt a quote and confirm the terms open its public commitment. */
export function openQuote(me: CoordinationKeyPair, quote: EncryptedQuote): QuoteBody {
  const body = QuoteBody.parse(openJson(me, { ephemeralPublicKey: quote.ephemeralPublicKey as Hex, ciphertext: quote.ciphertext as Hex }, quoteAad(quote))) as QuoteBody;
  if (body.quoteId.toLowerCase() !== quote.quoteId.toLowerCase() || body.rfqId.toLowerCase() !== quote.rfqId.toLowerCase())
    throw new CommitmentMismatch("quote envelope is for another quote");
  if (hashTerms(body.terms) !== quote.quoteCommitment) throw new CommitmentMismatch("terms do not open the quote commitment");
  return body;
}

export async function acceptRequest(s: Signer, chainId: number, rfqId: Hex, quoteId: Hex, termsHash: Hex): Promise<AcceptRequest> {
  const signature = await sign(s, chainId, ACCEPT_TYPES, "Accept", { rfqId, quoteId, termsHash });
  return { chainId, rfqId, quoteId, termsHash, signature };
}

export async function cancelRequest(s: Signer, chainId: number, rfqId: Hex): Promise<CancelRequest> {
  return { chainId, rfqId, signature: await sign(s, chainId, CANCEL_TYPES, "Cancel", { rfqId }) };
}

export async function linkRequest(s: Signer, chainId: number, rfqId: Hex, settlementId: Hex): Promise<LinkRequest> {
  const signature = await sign(s, chainId, LINK_TYPES, "LinkSettlement", { rfqId, settlementId });
  return { chainId, rfqId, settlementId, by: s.address, signature };
}

