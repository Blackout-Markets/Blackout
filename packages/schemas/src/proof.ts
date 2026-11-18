import { z } from "zod";
import { Address, Bytes32, UnixSeconds } from "./primitives";

/** Brief §10.2 */
export const ProofType = z.enum([
  "FUNDING",
  "OWNERSHIP",
  "ELIGIBILITY",
  "CREDENTIAL",
  "AGENT_AUTHORIZATION",
  "SETTLEMENT_DEPENDENCY",
  "PRICE_LIMIT",
]);
export type ProofType = z.infer<typeof ProofType>;

/** UI states (brief §14 Proof Center). "VERIFIED" only after an actual verifier returned true. */
export const ProofStatus = z.enum(["PENDING", "GENERATING", "VERIFIED", "EXPIRED", "INVALID", "REVOKED"]);

/** Brief §10.1 */
export const ProofRecord = z.object({
  proofId: Bytes32,
  proofType: ProofType,
  verifier: Address,
  subjectCommitment: Bytes32.optional(),
  issuedAt: UnixSeconds.optional(),
  expiresAt: UnixSeconds.optional(),
  revoked: z.boolean().optional(),
  publicSignalsHash: Bytes32,
  settlementIds: z.array(Bytes32).optional(),
  status: ProofStatus,
});
export type ProofRecord = z.infer<typeof ProofRecord>;

/** Brief §10.4 */
export const BlackoutReceipt = z.object({
  settlementId: Bytes32,
  chainId: z.number().int(),
  txHash: Bytes32,
  market: Address.optional(),
  timestamp: UnixSeconds,
  conditionCommitment: Bytes32,
  verifiedProofs: z.array(z.object({ type: ProofType, verifier: Address, result: z.literal(true) })),
  policyHash: Bytes32.optional(),
  privateTermsCommitment: Bytes32.optional(),
  finalState: z.literal("SETTLED"),
});
export type BlackoutReceipt = z.infer<typeof BlackoutReceipt>;
