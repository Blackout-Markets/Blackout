import type { Address, Hex, PublicClient } from "viem";
import { PROOF_REGISTRY_ABI } from "./abi";
import { proofIdOf, publicSignalsHash } from "./hash";

/** Why a proof does (or does not) satisfy a ProofCondition right now. Mirrors ProofRegistry.isValid. */
export type ProofStatus = "VALID" | "NOT_RECORDED" | "REVOKED" | "EXPIRED" | "TYPE_INACTIVE";

export type ProofCheck = {
  proofId: Hex;
  status: ProofStatus;
  /** True exactly when ProofCondition.isMet would return true for this statement. */
  valid: boolean;
  expiresAt: bigint;
  submitter?: Address;
};

/** Classify a registry record at `now` (unix seconds). Pure; same order of checks as ProofRegistry.isValid. */
export function classifyRecord(
  rec: { issuedAt: bigint; expiresAt: bigint; revoked: boolean },
  typeActive: boolean,
  now: bigint,
): ProofStatus {
  if (rec.issuedAt === 0n) return "NOT_RECORDED";
  if (rec.revoked) return "REVOKED";
  if (rec.expiresAt !== 0n && now >= rec.expiresAt) return "EXPIRED";
  if (!typeActive) return "TYPE_INACTIVE";
  return "VALID";
}

/**
 * Check, before calling finalize, whether a proof-gated condition (proofType, publicInputs) is satisfied on chain.
 * The final answer is the registry's own isValid at the latest block; the record and type are read to explain it.
 */
export async function checkProof(
  client: PublicClient,
  registry: Address,
  proofTypeIdHex: Hex,
  publicInputs: readonly Hex[],
): Promise<ProofCheck> {
  const proofId = proofIdOf(proofTypeIdHex, publicSignalsHash(publicInputs));
  const block = await client.getBlock();
  const [rec, type, valid] = await Promise.all([
    client.readContract({
      address: registry,
      abi: PROOF_REGISTRY_ABI,
      functionName: "getRecord",
      args: [proofId],
      blockNumber: block.number,
    }),
    client.readContract({
      address: registry,
      abi: PROOF_REGISTRY_ABI,
      functionName: "proofTypes",
      args: [proofTypeIdHex],
      blockNumber: block.number,
    }),
    client.readContract({
      address: registry,
      abi: PROOF_REGISTRY_ABI,
      functionName: "isValid",
      args: [proofId],
      blockNumber: block.number,
    }),
  ]);
  const status = classifyRecord(rec, type[1], block.timestamp);
  if ((status === "VALID") !== valid) {
    throw new Error(`registry isValid=${valid} disagrees with classified status ${status}`);
  }
  return {
    proofId,
    status,
    valid,
    expiresAt: rec.expiresAt,
    submitter: rec.issuedAt === 0n ? undefined : rec.submitter,
  };
}
