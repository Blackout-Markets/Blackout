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
  "SHIELDED_TRANSACT",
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

/** Brief §10.4, see docs/RECEIPT_SPEC.md. Built only from chain data; never from a client claim. */
export const VerifiedProof = z.object({
  /** Known label, or the raw registry type id when the type is not in the SDK's table. */
  type: z.union([ProofType, Bytes32]),
  proofTypeId: Bytes32,
  proofId: Bytes32,
  verifier: Address,
  publicSignalsHash: Bytes32,
  result: z.literal(true),
});
export type VerifiedProof = z.infer<typeof VerifiedProof>;

export const BlackoutReceipt = z.object({
  version: z.literal(1),
  settlementId: Bytes32,
  chainId: z.number().int(),
  txHash: Bytes32,
  blockNumber: z.number().int().nonnegative(),
  /** Settlement module that emitted SettlementReceipt (BilateralEscrow or AgreementEngine). */
  module: Address,
  kind: z.enum(["BILATERAL_ESCROW", "AGREEMENT"]),
  market: Address.optional(),
  timestamp: UnixSeconds,
  /** keccak256(abi.encode(Condition[])) of the agreement; keccak256 of the empty list for escrow. */
  conditionCommitment: Bytes32,
  conditionCount: z.number().int().nonnegative(),
  verifiedProofs: z.array(VerifiedProof),
  policyHash: Bytes32.optional(),
  /** Terms hash bound onchain. T1 terms travel in public calldata: this is a commitment, not shielding. */
  privateTermsCommitment: Bytes32,
  termsVisibility: z.enum(["PUBLIC_CALLDATA", "SHIELDED"]),
  /** Hash emitted by the contract: keccak256(abi.encode(id, termsHash, chainid, block.timestamp)). */
  receiptHash: Bytes32,
  finalState: z.literal("SETTLED"),
});
export type BlackoutReceipt = z.infer<typeof BlackoutReceipt>;
