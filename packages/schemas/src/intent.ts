import { z } from "zod";
import { Address, Bytes32, Hex, Side, UnixSeconds } from "./primitives";
import { PrivacyMode } from "./privacy";
import { ProofType } from "./proof";

/**
 * Brief §8.3. Public shape of a Shielded Intent. Size and price appear ONLY as commitments;
 * plaintext lives client-side (or encrypted for an explicit recipient).
 */
export const IntentStatus = z.enum(["OPEN", "MATCHED", "EXPIRED", "CANCELLED"]);

export const PrivateIntent = z
  .object({
    intentId: Bytes32,
    maker: Address,
    market: Address,
    side: Side,
    sizeCommitment: Bytes32,
    priceCommitment: Bytes32.optional(),
    deadline: UnixSeconds,
    settlementAsset: Address,
    visibilityPolicy: z.enum(["MAKER_ONLY", "INVITED_COUNTERPARTIES", "ELIGIBLE_COUNTERPARTIES"]),
    privacyMode: PrivacyMode,
    requiredProofTypes: z.array(ProofType),
    policyHash: Bytes32.optional(),
    status: IntentStatus,
  })
  .strict(); // strict: an accidental plaintext `size`/`price` field fails validation instead of leaking.
export type PrivateIntent = z.infer<typeof PrivateIntent>;

/** Brief §8.4 RFQ lifecycle. */
export const RfqStatus = z.enum([
  "DRAFT",
  "OPEN",
  "QUOTING",
  "NEGOTIATING",
  "ACCEPTED",
  "AWAITING_PROOFS",
  "READY_TO_FUND",
  "FUNDED",
  "SETTLED",
  "EXPIRED",
  "CANCELLED",
]);
export type RfqStatus = z.infer<typeof RfqStatus>;

export const RFQ = z
  .object({
    id: Bytes32,
    marketAddress: Address,
    maker: Address,
    side: Side,
    sizeCommitment: Bytes32,
    limitCommitment: Bytes32.optional(),
    settlementAsset: Address,
    createdAt: UnixSeconds,
    expiresAt: UnixSeconds,
    requiredProofs: z.array(ProofType),
    privacyMode: PrivacyMode,
    status: RfqStatus,
  })
  .strict();
export type RFQ = z.infer<typeof RFQ>;

/** Brief §21 encrypted quote envelope. The relay stores this; it never sees plaintext. */
export const EncryptedQuote = z
  .object({
    quoteId: Bytes32,
    rfqId: Bytes32,
    sender: Address,
    recipient: Address,
    ciphertext: Hex,
    ephemeralPublicKey: Hex,
    quoteCommitment: Bytes32,
    expiresAt: UnixSeconds,
    signature: Hex,
  })
  .strict();
export type EncryptedQuote = z.infer<typeof EncryptedQuote>;

/** Allowed RFQ transitions. Anything not listed is rejected by the state machine. */
export const RFQ_TRANSITIONS: Record<RfqStatus, RfqStatus[]> = {
  DRAFT: ["OPEN", "CANCELLED"],
  OPEN: ["QUOTING", "EXPIRED", "CANCELLED"],
  QUOTING: ["NEGOTIATING", "ACCEPTED", "EXPIRED", "CANCELLED"],
  NEGOTIATING: ["ACCEPTED", "EXPIRED", "CANCELLED"],
  ACCEPTED: ["AWAITING_PROOFS", "READY_TO_FUND", "EXPIRED", "CANCELLED"],
  AWAITING_PROOFS: ["READY_TO_FUND", "EXPIRED", "CANCELLED"],
  READY_TO_FUND: ["FUNDED", "EXPIRED", "CANCELLED"],
  FUNDED: ["SETTLED", "EXPIRED"],
  SETTLED: [],
  EXPIRED: [],
  CANCELLED: [],
};

export function canTransition(from: RfqStatus, to: RfqStatus): boolean {
  return RFQ_TRANSITIONS[from].includes(to);
}
