import { z } from "zod";
import { Address, Bytes32, DecimalString, UnixSeconds } from "./primitives";

export const AgentAction = z.enum([
  "CREATE_INTENT",
  "CREATE_RFQ",
  "QUOTE",
  "COUNTER",
  "ACCEPT",
  "GENERATE_PROOF",
  "FUND",
  "SETTLE",
  "REFUND",
  "WITHDRAW",
]);
export type AgentAction = z.infer<typeof AgentAction>;

/** Brief §11.1. allowWithdraw defaults to false and must be opted into explicitly. */
export const AgentPolicy = z
  .object({
    owner: Address,
    agentKey: Address,
    validAfter: UnixSeconds,
    validUntil: UnixSeconds,
    allowedMarkets: z.array(Address),
    allowedContracts: z.array(Address),
    allowedActions: z.array(AgentAction),
    maxPerTradeUsd: DecimalString,
    maxDailyUsd: DecimalString,
    maxOpenIntents: z.number().int().nonnegative(),
    allowWithdraw: z.boolean().default(false),
    policyNonce: Bytes32,
  })
  .refine((p) => p.validUntil > p.validAfter, "validUntil must be after validAfter")
  .refine((p) => p.allowWithdraw || !p.allowedActions.includes("WITHDRAW"), "WITHDRAW action requires allowWithdraw=true");
export type AgentPolicy = z.infer<typeof AgentPolicy>;

export const PolicyDecision = z.object({
  decisionId: z.string(),
  policyHash: Bytes32,
  action: AgentAction,
  allowed: z.boolean(),
  reason: z.string().optional(),
  at: UnixSeconds,
});
export type PolicyDecision = z.infer<typeof PolicyDecision>;
