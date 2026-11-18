import { z } from "zod";
import { Address, Bytes32, DecimalString, UnixSeconds } from "./primitives";
import { ProofType } from "./proof";

/** Brief §7.3 / §21 condition modules. Mirrors the on-chain condition adapters (M1). */
export const TimeCondition = z.object({
  kind: z.literal("TIME"),
  op: z.enum(["GTE", "LTE"]),
  timestamp: UnixSeconds,
});
export const OracleCondition = z.object({
  kind: z.literal("ORACLE"),
  feed: Address,
  op: z.enum(["GTE", "LTE"]),
  value: DecimalString,
  maxAgeSeconds: z.number().int().positive(), // brief §7 T1: no oracle result without freshness validation
});
export const ProofCondition = z.object({ kind: z.literal("PROOF"), proofType: ProofType, verifier: Address });
export const AttestationCondition = z.object({ kind: z.literal("ATTESTATION"), attester: Address, schema: Bytes32 });
export const SettlementDependencyCondition = z.object({
  kind: z.literal("SETTLEMENT_FINAL"),
  settlementId: Bytes32,
});
export const ObjectionCondition = z.object({
  kind: z.literal("NO_OBJECTION"),
  objectors: z.array(Address).min(1),
  deadline: UnixSeconds,
});
export const ApprovalCondition = z.object({
  kind: z.literal("K_OF_N_APPROVAL"),
  approvers: z.array(Address).min(1),
  threshold: z.number().int().positive(),
});
export const ExternalCondition = z.object({ kind: z.literal("EXTERNAL"), adapter: Address, data: z.string() });

export type Condition =
  | z.infer<typeof TimeCondition>
  | z.infer<typeof OracleCondition>
  | z.infer<typeof ProofCondition>
  | z.infer<typeof AttestationCondition>
  | z.infer<typeof SettlementDependencyCondition>
  | z.infer<typeof ObjectionCondition>
  | z.infer<typeof ApprovalCondition>
  | z.infer<typeof ExternalCondition>
  | { kind: "AND" | "OR"; children: Condition[] }
  | { kind: "THRESHOLD"; threshold: number; children: Condition[] };

export const Condition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    TimeCondition,
    OracleCondition,
    ProofCondition,
    AttestationCondition,
    SettlementDependencyCondition,
    ObjectionCondition,
    ApprovalCondition,
    ExternalCondition,
    z.object({ kind: z.enum(["AND", "OR"]), children: z.array(Condition).min(1) }),
    z
      .object({ kind: z.literal("THRESHOLD"), threshold: z.number().int().positive(), children: z.array(Condition).min(1) })
      .refine((c) => c.threshold <= c.children.length, "threshold exceeds number of children"),
  ]),
);

export const Agreement = z.object({
  agreementId: Bytes32,
  creator: Address,
  counterparty: Address,
  termsCommitment: Bytes32,
  assetReference: Address,
  deadline: UnixSeconds,
  conditions: z.array(Condition),
  status: z.enum(["CREATED", "COMMITTED", "SATISFIED", "SETTLED", "RETURNED", "CANCELLED"]),
});
export type Agreement = z.infer<typeof Agreement>;

/** Brief §7.2 escrow states — must match contracts/src enum order (checked in M1 bindings test). */
export const SettlementState = z.enum([
  "CREATED",
  "AWAITING_FUNDING",
  "PARTIALLY_FUNDED",
  "FUNDED",
  "SETTLED",
  "EXPIRED",
  "REFUNDED",
  "CANCELLED",
]);
export type SettlementState = z.infer<typeof SettlementState>;
