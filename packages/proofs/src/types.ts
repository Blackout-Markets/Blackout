import type { ProofType } from "@blackout/schemas";
import { keccak256, stringToHex, type Hex } from "viem";

/**
 * Registry proof-type ids: keccak256 of a versioned label. A new circuit version is a new id, never a re-bind
 * (ProofRegistry fixes the verifier of a type forever). Mirrors the ids used in contracts/script and forge tests.
 */
export const PROOF_TYPE_LABELS = {
  SHIELDED_TRANSACT: "blackout.proof.shielded-transact.v1",
  FUNDING: "blackout.proof.funding.v2",
  OWNERSHIP: "blackout.proof.ownership.v1",
  ELIGIBILITY: "blackout.proof.eligibility.v1",
  CREDENTIAL: "blackout.proof.credential.v1",
  AGENT_AUTHORIZATION: "blackout.proof.agent-authorization.v1",
  SETTLEMENT_DEPENDENCY: "blackout.proof.settlement-dependency.v1",
  PRICE_LIMIT: "blackout.proof.price-limit.v1",
} as const satisfies Record<ProofType, string>;

export function proofTypeId(t: ProofType): Hex {
  return keccak256(stringToHex(PROOF_TYPE_LABELS[t]));
}

const BY_ID = new Map<string, ProofType>(
  (Object.keys(PROOF_TYPE_LABELS) as ProofType[]).map((t) => [proofTypeId(t).toLowerCase(), t]),
);

/** Label for a registry type id, or undefined when the SDK does not know it. */
export function proofTypeOf(id: Hex): ProofType | undefined {
  return BY_ID.get(id.toLowerCase());
}
