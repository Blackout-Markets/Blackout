import { normalize, logSafe, freshness, toProofStruct, AGENT_PROOF_GATE_ABI, EXTERNAL_PROOF_REGISTRY_ABI, idToBytes32, type TransgateResult, type ZkPassProofStruct } from "@blackout/proofs";
import { decodeAbiParameters, encodeAbiParameters, encodeFunctionData, getAddress, isAddress, type Address, type Hex, type PublicClient } from "viem";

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

type PrepareBody = { schemaId?: string; subject?: string; binding?: string; maxAgeSeconds?: number };

/**
 * Preflight for a zkPass proof: validates the requirement, returns the exact TransGate launch arguments when a DevHub
 * app id is configured, the verify endpoint, and the agreement condition params. Never issues a proof itself and never
 * touches source data; `ready:false` means the server is missing the app id (owner action at dev.zkpass.org).
 */
export async function zkpassPrepare(cfg: ZkPassConfig, chainId: number, body: unknown) {
  const b = (body ?? {}) as PrepareBody;
  if (!b.schemaId) throw bad("`schemaId` is required");
  const schema = cfg.schemas.find((s) => s.schemaId === b.schemaId);
  if (!schema) throw new ZkPassApiError(404, "UNKNOWN_SCHEMA", `schema ${b.schemaId} is not configured for BLACKOUT`);
  if (!b.subject || !isAddress(b.subject)) throw bad("`subject` must be the wallet the proof is bound to");
  const maxAge = b.maxAgeSeconds ?? 3600;
  if (!Number.isInteger(maxAge) || maxAge < 0 || maxAge > 2_592_000) throw bad("`maxAgeSeconds` must be an integer 0..2592000");
  if (b.binding !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(b.binding)) throw bad("`binding` must be bytes32 (agreement id or gate binding)");
  const d = await cfg.deployment(chainId);
  const subject = getAddress(b.subject);
  const binding = (b.binding ?? null) as Hex | null;
  return {
    provider: "zkpass",
    chainId,
    ready: !!cfg.appId,
    appId: cfg.appId ?? null,
    schema: { schemaId: schema.schemaId, label: schema.label, predicate: schema.predicate, use: schema.use },
    requirement: { binding, subject, maxAgeSeconds: maxAge, oneTimeUse: true },
    // what the browser must run; only present once the owner registers the project in zkPass DevHub
    launch: cfg.appId
      ? {
          sdk: "@zkpass/transgate-js-sdk",
          action: "TransgateConnect.launch",
          args: { appId: cfg.appId, schemaId: schema.schemaId, recipient: subject },
        }
      : null,
    verify: {
      method: "POST",
      path: `/api/v1/proofs/zkpass/verify?chainId=${chainId}`,
      body: { schemaId: schema.schemaId, recipient: subject, result: "<TransGate launch() result>", ...(binding ? { binding } : {}) },
    },
    condition: d?.condition
      ? {
          module: d.condition,
          params: encodeAbiParameters(
            [{ type: "bytes32" }, { type: "address" }, { type: "uint64" }],
            [idToBytes32(schema.schemaId), subject, BigInt(maxAge)],
          ),
        }
      : null,
    missing: cfg.appId ? [] : ["BLACKOUT_ZKPASS_APP_ID (zkPass DevHub project for blackoutmarkets.xyz)"],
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

const B32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO = "0x0000000000000000000000000000000000000000";
const asciiOf = (h: Hex) => {
  const b = Buffer.from(h.slice(2), "hex");
  const end = b.indexOf(0);
  return b.subarray(0, end < 0 ? 32 : end).toString("latin1");
};
const needRegistry = async (cfg: ZkPassConfig, client: PublicClient | undefined, chainId: number) => {
  const d = await cfg.deployment(chainId);
  if (!d?.registry || !client) throw new ZkPassApiError(404, "NOT_DEPLOYED", `zkPass contracts are not deployed on chain ${chainId}`);
  return { d, registry: d.registry, client };
};

/** One on-chain receipt (ExternalProofRegistry.getReceipt) with UI freshness. Only hashes/ids: no source data exists on chain. */
export async function zkpassReceipt(cfg: ZkPassConfig, client: PublicClient | undefined, chainId: number, receiptId: string, q: URLSearchParams, now: number) {
  if (!B32.test(receiptId)) throw bad("receipt id must be bytes32 (ExternalProofRegistry.receiptIdOf(binding, schemaId))");
  const { registry } = await needRegistry(cfg, client, chainId);
  const r = await client!.readContract({ address: registry, abi: EXTERNAL_PROOF_REGISTRY_ABI, functionName: "getReceipt", args: [receiptId as Hex] });
  if (r.registeredAt === 0n) throw new ZkPassApiError(404, "NOT_FOUND", "no receipt with this id");
  const maxAge = Number(q.get("maxAge") ?? "0");
  return {
    provider: "zkpass",
    receiptId,
    schemaId: asciiOf(r.schemaId),
    taskId: asciiOf(r.taskId),
    subject: r.subject,
    consumer: r.consumer === ZERO ? null : r.consumer,
    registeredAt: Number(r.registeredAt),
    consumedAt: r.consumedAt === 0n ? null : Number(r.consumedAt),
    state: freshness(Number(r.registeredAt), Number.isInteger(maxAge) && maxAge > 0 ? maxAge : 0, now, r.consumedAt !== 0n),
    publicFieldsHash: r.publicFieldsHash,
    rawValue: null,
  };
}

/** Unsigned `consume(receiptId)`: only the consumer named at registration may send it (the registry enforces it). */
export async function zkpassConsume(cfg: ZkPassConfig, client: PublicClient | undefined, chainId: number, receiptId: string, body: unknown) {
  if (!B32.test(receiptId)) throw bad("receipt id must be bytes32");
  const from = (body as { from?: string } | undefined)?.from;
  if (!from || !isAddress(from)) throw bad("`from` must be the consumer address");
  const { registry } = await needRegistry(cfg, client, chainId);
  const r = await client!.readContract({ address: registry, abi: EXTERNAL_PROOF_REGISTRY_ABI, functionName: "getReceipt", args: [receiptId as Hex] });
  if (r.registeredAt === 0n) throw new ZkPassApiError(404, "NOT_FOUND", "no receipt with this id");
  if (r.consumedAt !== 0n) throw new ZkPassApiError(409, "CONSUMED", "receipt already consumed");
  if (getAddress(r.consumer) !== getAddress(from)) throw new ZkPassApiError(403, "NOT_CONSUMER", "only the consumer named at registration can consume this receipt");
  return {
    chainId,
    from: getAddress(from),
    to: registry,
    data: encodeFunctionData({ abi: EXTERNAL_PROOF_REGISTRY_ABI, functionName: "consume", args: [receiptId as Hex] }),
    value: "0",
    summary: `mark zkPass receipt ${receiptId} consumed (one-time use)`,
  };
}

/**
 * Proof requirement of an agreement (settlement): reads its ZkPassProofCondition entries from the agreement struct and
 * checks each on chain. The agreement struct is what POST /agreements returned (the id is its hash).
 */
export async function zkpassSettlementRequirements(
  cfg: ZkPassConfig,
  client: PublicClient | undefined,
  chainId: number,
  id: string,
  conditions: { module: Address; params: Hex }[],
) {
  if (!B32.test(id)) throw bad("settlement id must be bytes32");
  const { d, registry } = await needRegistry(cfg, client, chainId);
  if (!d.condition) throw new ZkPassApiError(404, "NOT_DEPLOYED", `ZkPassProofCondition is not deployed on chain ${chainId}`);
  const out = [];
  for (const [i, c] of conditions.entries()) {
    if (getAddress(c.module) !== d.condition) continue;
    const [schemaHex, subject, maxAge] = decodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint64" }], c.params);
    const met = await client!.readContract({ address: registry, abi: EXTERNAL_PROOF_REGISTRY_ABI, functionName: "isValidFor", args: [id as Hex, schemaHex, subject, maxAge] });
    const schemaId = asciiOf(schemaHex);
    out.push({
      index: i,
      provider: "zkpass",
      schemaId,
      label: cfg.schemas.find((s) => s.schemaId === schemaId)?.label ?? null,
      subject,
      maxAgeSeconds: Number(maxAge),
      oneTimeUse: true,
      status: met ? "VERIFIED" : "REQUIRED",
      rawValue: null,
    });
  }
  return { settlementId: id, requirements: out, met: out.length > 0 && out.every((x) => x.status === "VERIFIED") };
}

/** Proof policy of an AgentProofGate: which schema unlocks a session, for which principal, and the next binding. */
export async function zkpassAgentProofPolicy(client: PublicClient | undefined, gate: string) {
  if (!isAddress(gate)) throw bad("gate must be an AgentProofGate address");
  if (!client) throw new ZkPassApiError(404, "NOT_DEPLOYED", "no RPC for this chain");
  const g = getAddress(gate);
  try {
    const [account, principal, schemaHex, grants, nextBinding] = await Promise.all([
      client.readContract({ address: g, abi: AGENT_PROOF_GATE_ABI, functionName: "account" }),
      client.readContract({ address: g, abi: AGENT_PROOF_GATE_ABI, functionName: "principal" }),
      client.readContract({ address: g, abi: AGENT_PROOF_GATE_ABI, functionName: "schemaId" }),
      client.readContract({ address: g, abi: AGENT_PROOF_GATE_ABI, functionName: "grants" }),
      client.readContract({ address: g, abi: AGENT_PROOF_GATE_ABI, functionName: "nextBinding" }),
    ]);
    return { gate: g, account: account === ZERO ? null : account, principal, schemaId: asciiOf(schemaHex), grants: Number(grants), nextBinding, proofRequired: true };
  } catch {
    throw new ZkPassApiError(404, "NOT_AGENT_PROOF_GATE", `${g} is not an AgentProofGate on this chain`);
  }
}

type SessionBody = {
  from?: string;
  schemaId?: string;
  result?: TransgateResult;
  agent?: string;
  validAfter?: number;
  validUntil?: number;
  policyHash?: string;
  calls?: { target: string; selector: string }[];
  limits?: { token: string; perCall: string; daily: string }[];
};

/**
 * Unsigned AgentProofGate.grantSessionWithProof: the principal sends it; the gate verifies the zkPass proof on chain,
 * consumes it and only then grants the AgentAccount session. Pre-checks the proof off-chain so a bad proof fails here.
 */
export async function zkpassSessionWithProof(cfg: ZkPassConfig, client: PublicClient | undefined, chainId: number, gate: string, body: unknown, now: number) {
  const b = (body ?? {}) as SessionBody;
  const policy = await zkpassAgentProofPolicy(client, gate);
  if (!b.from || !isAddress(b.from) || getAddress(b.from) !== policy.principal) throw new ZkPassApiError(403, "NOT_PRINCIPAL", "only the gate principal can grant a session");
  if (!policy.account) throw new ZkPassApiError(409, "NO_ACCOUNT", "gate has no AgentAccount linked yet (setAccount)");
  if (!b.agent || !isAddress(b.agent)) throw bad("`agent` must be the session key address");
  if (!b.result) throw bad("`result` must be the TransGate launch() result for the principal");
  const schemaId = b.schemaId ?? policy.schemaId;
  if (schemaId !== policy.schemaId) throw new ZkPassApiError(422, "WRONG_SCHEMA", `this gate requires schema ${policy.schemaId}`);
  const validAfter = b.validAfter ?? now;
  const validUntil = b.validUntil ?? now + 86_400;
  if (!(validUntil > validAfter && validUntil > now)) throw bad("validUntil must be after validAfter and in the future");
  if (!b.policyHash || !B32.test(b.policyHash)) throw bad("`policyHash` must be bytes32 (owner-signed policy hash)");
  const calls = (b.calls ?? []).map((c) => {
    if (!isAddress(c.target) || !/^0x[0-9a-fA-F]{8}$/.test(c.selector)) throw bad("calls[] need {target, selector(4 bytes)}");
    return { target: getAddress(c.target), selector: c.selector as Hex };
  });
  const limits = (b.limits ?? []).map((l) => {
    if (!isAddress(l.token) || !/^\d+$/.test(l.perCall) || !/^\d+$/.test(l.daily)) throw bad("limits[] need {token, perCall, daily} (base units)");
    return { token: getAddress(l.token), perCall: BigInt(l.perCall), daily: BigInt(l.daily) };
  });
  if (!calls.length || !limits.length) throw bad("a session needs at least one call and one limit (AgentAccount caps stay enforced)");
  const d = await cfg.deployment(chainId);
  const { receipt } = await normalize({ schemaId, label: schemaId, predicate: "gate schema", recipient: policy.principal }, b.result, { now, allocator: d?.allocator });
  if (receipt.status !== "VALID") throw new ZkPassApiError(422, "PROOF_REJECTED", `zkPass proof rejected: ${receipt.reason}`);
  const proof = toProofStruct(schemaId, b.result);
  return {
    chainId,
    from: policy.principal,
    to: policy.gate,
    data: encodeFunctionData({
      abi: AGENT_PROOF_GATE_ABI,
      functionName: "grantSessionWithProof",
      args: [proof as never, getAddress(b.agent), validAfter, validUntil, b.policyHash as Hex, calls, limits],
    }),
    value: "0",
    binding: policy.nextBinding,
    proofId: receipt.proofId,
    summary: `grant session to ${getAddress(b.agent)} on ${policy.account} after verifying zkPass proof (${schemaId}) for ${policy.principal}; caps stay enforced by AgentAccount`,
  };
}

export type { ZkPassProofStruct };
