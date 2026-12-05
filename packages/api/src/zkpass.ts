import { normalize, logSafe, EXTERNAL_PROOF_REGISTRY_ABI, idToBytes32, type TransgateResult, type ZkPassProofStruct } from "@blackout/proofs";
import { encodeAbiParameters, encodeFunctionData, getAddress, isAddress, type Address, type Hex, type PublicClient } from "viem";

/**
 * BLACKOUT × zkPass REST surface (docs/ZKPASS_INTEGRATION.md §API). Read-only + verify + prepare: the server never
 * signs, never sees source data, and never stores raw TransGate payloads (only the log-safe receipt view goes out).
 */

export type ZkPassSchema = { schemaId: string; label: string; predicate: string; use: "settlement" | "agent" | "any" };

export type ZkPassDeployment = {
  chainId: number;
  verifier?: Address;
  registry?: Address;
  condition?: Address;
  allocator: Address;
  conditionListed: boolean;
};

export type ZkPassConfig = {
  /** zkPass DevHub app id (public). Undefined until the project is registered. */
  appId?: string;
  schemas: ZkPassSchema[];
  deployment: (chainId: number) => Promise<ZkPassDeployment | undefined>;
};

export class ZkPassApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const bad = (m: string) => new ZkPassApiError(400, "BAD_REQUEST", m);

/** Capability status, honest per chain: LIVE only when the piece really exists on that chain. */
export async function zkpassStatus(cfg: ZkPassConfig, chainId: number) {
  const d = await cfg.deployment(chainId);
  const state = (ok: boolean, planned = "PLANNED") => (ok ? "LIVE" : planned);
  return {
    provider: "zkpass",
    method: "zkTLS / TransGate",
    chainId,
    appId: cfg.appId ?? null,
    schemas: cfg.schemas.length,
    contracts: d ? { verifier: d.verifier ?? null, registry: d.registry ?? null, condition: d.condition ?? null, allocator: d.allocator } : null,
    modules: {
      transgate: cfg.appId && cfg.schemas.length ? "CONNECTED" : "NOT CONFIGURED",
      onchainVerifier: state(!!d?.verifier),
      proofGatedSettlement: state(!!d?.condition && d.conditionListed, d?.condition ? "PENDING ALLOW-LIST" : "PLANNED"),
      proofGatedAgentAuthority: state(!!d?.registry, "PLANNED"),
    },
    privacy: { rawDataStored: false, rawDataToLlm: false },
  };
}

type VerifyBody = { schemaId?: string; recipient?: string; binding?: string; result?: TransgateResult };

/** Off-chain pre-check of a TransGate result (same checks as ZkPassVerifier). Returns the log-safe receipt only. */
export async function zkpassVerify(cfg: ZkPassConfig, chainId: number, body: unknown, now: number) {
  const b = (body ?? {}) as VerifyBody;
  const schema = cfg.schemas.find((s) => s.schemaId === b.schemaId);
  if (!b.schemaId) throw bad("`schemaId` is required");
  if (!schema) throw new ZkPassApiError(404, "UNKNOWN_SCHEMA", `schema ${b.schemaId} is not configured for BLACKOUT`);
  if (!b.recipient || !isAddress(b.recipient)) throw bad("`recipient` must be the wallet the proof is bound to");
  if (!b.result || typeof b.result !== "object") throw bad("`result` must be the TransGate launch() result");
  const d = await cfg.deployment(chainId);
  let out;
  try {
    out = await normalize({ schemaId: schema.schemaId, label: schema.label, predicate: schema.predicate, recipient: getAddress(b.recipient) }, b.result, {
      now,
      allocator: d?.allocator,
    });
  } catch (e) {
    throw bad(e instanceof Error ? e.message : "malformed result");
  }
  const { receipt, proof } = out;
  let registerTx: { to: Address; data: Hex; summary: string } | undefined;
  if (receipt.status === "VALID" && d?.registry && b.binding && /^0x[0-9a-fA-F]{64}$/.test(b.binding)) {
    registerTx = {
      to: d.registry,
      data: encodeFunctionData({ abi: EXTERNAL_PROOF_REGISTRY_ABI, functionName: "registerZkPass", args: [proof as never, b.binding as Hex, "0x0000000000000000000000000000000000000000"] }),
      summary: `register zkPass proof (${schema.label}) for ${receipt.subject} under binding ${b.binding}`,
    };
  }
  return { receipt: logSafe(receipt), subject: receipt.subject, proofId: receipt.proofId, reason: receipt.reason ?? null, registerTx };
}

/** Is a proof requirement met on chain right now? (ZkPassProofCondition semantics) */
export async function zkpassRequirement(cfg: ZkPassConfig, client: PublicClient | undefined, chainId: number, q: URLSearchParams) {
  const binding = q.get("binding") ?? "";
  const schemaId = q.get("schemaId") ?? "";
  const subject = q.get("subject") ?? "";
  const maxAge = Number(q.get("maxAge") ?? "0");
  if (!/^0x[0-9a-fA-F]{64}$/.test(binding)) throw bad("?binding= must be bytes32 (agreement id or gate binding)");
  if (!schemaId) throw bad("?schemaId= is required");
  if (!isAddress(subject)) throw bad("?subject= must be an address");
  if (!Number.isInteger(maxAge) || maxAge < 0) throw bad("?maxAge= must be seconds >= 0");
  const d = await cfg.deployment(chainId);
  if (!d?.registry || !client) throw new ZkPassApiError(404, "NOT_DEPLOYED", `zkPass contracts are not deployed on chain ${chainId}`);
  const met = await client.readContract({
    address: d.registry,
    abi: EXTERNAL_PROOF_REGISTRY_ABI,
    functionName: "isValidFor",
    args: [binding as Hex, idToBytes32(schemaId), getAddress(subject), BigInt(maxAge)],
  });
  return {
    binding,
    schemaId,
    subject: getAddress(subject),
    maxAge,
    met,
    // the agreement condition params, ready for POST /agreements conditions[]
    condition: d.condition ? { module: d.condition, params: encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint64" }], [idToBytes32(schemaId), getAddress(subject), BigInt(maxAge)]) } : null,
  };
}

export type { ZkPassProofStruct };
