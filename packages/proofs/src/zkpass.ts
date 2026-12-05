import {
  encodeAbiParameters,
  getAddress,
  keccak256,
  recoverMessageAddress,
  stringToHex,
  type Address,
  type Hex,
} from "viem";

/**
 * BLACKOUT × zkPass adapter (docs/ZKPASS_INTEGRATION.md).
 *
 * zkPass TransGate (`@zkpass/transgate-js-sdk`, browser + extension/app) runs a zkTLS session against the user's
 * HTTPS source and returns a signed result. This package never sees the source data or credentials: it takes that
 * result, checks the two zkPass signatures exactly like the on-chain `ZkPassVerifier`, and normalises it into a
 * BLACKOUT receipt plus the calldata struct for `ExternalProofRegistry.registerZkPass`.
 */

/** zkPass EVM task allocator (TransGate JS SDK `EVMTaskAllocator`). */
export const ZKPASS_EVM_ALLOCATOR: Address = "0x19a567b3b212a5b35bA0E3B600FbEd5c2eE9083d";

/** TransGate `launch(schemaId, recipient)` result, EVM path (field names as the SDK returns them). */
export type TransgateResult = {
  taskId: string;
  publicFields?: unknown[];
  allocatorAddress: string;
  publicFieldsHash: Hex;
  allocatorSignature: Hex;
  uHash: Hex;
  validatorAddress: string;
  validatorSignature: Hex;
  recipient?: string;
};

/** Struct passed to ZkPassVerifier / ExternalProofRegistry (contracts/src/proofs/zkpass). */
export type ZkPassProofStruct = {
  taskId: Hex;
  schemaId: Hex;
  uHash: Hex;
  recipient: Address;
  publicFieldsHash: Hex;
  validator: Address;
  allocatorSignature: Hex;
  validatorSignature: Hex;
};

export type ExternalProofStatus = "VALID" | "INVALID" | "EXPIRED" | "CONSUMED";

/** Normalised receipt: what BLACKOUT stores, logs and shows. Never contains raw source data. */
export type BlackoutExternalProofReceipt = {
  provider: "zkpass";
  proofId: Hex;
  schemaId: string;
  taskId: string;
  subject: Address;
  publicFieldsHash: Hex;
  uHash: Hex;
  validator: Address;
  allocator: Address;
  predicateLabel: string;
  checkedAt: number;
  status: ExternalProofStatus;
  reason?: string;
  providerPayloadHash: Hex;
};

/** ASCII id right-padded to 32 bytes, as TransGate signs it (`stringToHex` of a 32-char id). */
export function idToBytes32(id: string): Hex {
  if (id.length === 0 || id.length > 32) throw new RangeError("zkPass id must be 1..32 ASCII chars");
  return stringToHex(id, { size: 32 });
}

export function toProofStruct(schemaId: string, r: TransgateResult): ZkPassProofStruct {
  if (!r.recipient) throw new Error("zkPass result has no recipient: launch TransGate with the wallet address");
  return {
    taskId: idToBytes32(r.taskId),
    schemaId: idToBytes32(schemaId),
    uHash: r.uHash,
    recipient: getAddress(r.recipient),
    publicFieldsHash: r.publicFieldsHash,
    validator: getAddress(r.validatorAddress),
    allocatorSignature: r.allocatorSignature,
    validatorSignature: r.validatorSignature,
  };
}

const safeRecover = async (hash: Hex, signature: Hex) => {
  try {
    return await recoverMessageAddress({ message: { raw: hash }, signature });
  } catch {
    return undefined;
  }
};

/** Same two checks as ZkPassVerifier.verify: allocator signed (task, schema, validator); validator signed the result. */
export async function verifyZkPass(
  p: ZkPassProofStruct,
  allocator: Address = ZKPASS_EVM_ALLOCATOR,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const a = keccak256(
    encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "address" }], [p.taskId, p.schemaId, p.validator]),
  );
  if ((await safeRecover(a, p.allocatorSignature)) !== getAddress(allocator)) return { ok: false, reason: "allocator signature" };
  const v = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }],
      [p.taskId, p.schemaId, p.uHash, p.publicFieldsHash, p.recipient],
    ),
  );
  if ((await safeRecover(v, p.validatorSignature)) !== p.validator) return { ok: false, reason: "validator signature" };
  return { ok: true };
}

export type ProofRequirement = {
  schemaId: string;
  label: string;
  /** Human-readable predicate configured in the zkPass schema, e.g. "balance >= 10000 USD". */
  predicate: string;
  /** Wallet the proof must be bound to (TransGate recipient). */
  recipient: Address;
  /** Registry binding: agreement id or AgentProofGate.nextBinding(). */
  binding?: Hex;
  maxAgeSeconds?: number;
};

/** Verify a TransGate result against a requirement and normalise it. Throws nothing on bad proofs: status says why. */
export async function normalize(
  req: ProofRequirement,
  r: TransgateResult,
  opts: { now?: number; allocator?: Address } = {},
): Promise<{ receipt: BlackoutExternalProofReceipt; proof: ZkPassProofStruct }> {
  const proof = toProofStruct(req.schemaId, r);
  const checked = await verifyZkPass(proof, opts.allocator);
  let reason = checked.ok ? undefined : checked.reason;
  if (!reason && proof.recipient !== getAddress(req.recipient)) reason = "wrong recipient";
  const receipt: BlackoutExternalProofReceipt = {
    provider: "zkpass",
    proofId: keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [proof.taskId, proof.schemaId])),
    schemaId: req.schemaId,
    taskId: r.taskId,
    subject: proof.recipient,
    publicFieldsHash: proof.publicFieldsHash,
    uHash: proof.uHash,
    validator: proof.validator,
    allocator: getAddress(opts.allocator ?? ZKPASS_EVM_ALLOCATOR),
    predicateLabel: req.predicate,
    checkedAt: opts.now ?? Math.floor(Date.now() / 1000),
    status: reason ? "INVALID" : "VALID",
    reason,
    // hash of the signed fields only; publicFields (schema-defined disclosures) are deliberately left out
    providerPayloadHash: keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }],
        [proof.taskId, proof.schemaId, proof.uHash, proof.publicFieldsHash, proof.recipient],
      ),
    ),
  };
  return { receipt, proof };
}

/** Freshness state for the UI, counted from on-chain registration (zkPass results carry no signed timestamp). */
export function freshness(
  registeredAt: number,
  maxAgeSeconds: number,
  now: number,
  consumed = false,
): "Fresh" | "Expiring Soon" | "Expired" | "Consumed" {
  if (consumed) return "Consumed";
  if (maxAgeSeconds === 0) return "Fresh";
  const left = registeredAt + maxAgeSeconds - now;
  if (left < 0) return "Expired";
  return left <= maxAgeSeconds / 5 ? "Expiring Soon" : "Fresh";
}

/** Log-safe view: the only fields allowed in logs, telemetry and MCP output. */
export const logSafe = (r: BlackoutExternalProofReceipt) => ({
  provider: r.provider,
  proofId: r.proofId,
  schemaId: r.schemaId,
  status: r.status,
  predicate: r.predicateLabel,
  result: r.status === "VALID",
  rawValue: null,
  checkedAt: r.checkedAt,
});

const ZKPASS_PROOF_TUPLE = {
  name: "p",
  type: "tuple",
  components: [
    { name: "taskId", type: "bytes32" },
    { name: "schemaId", type: "bytes32" },
    { name: "uHash", type: "bytes32" },
    { name: "recipient", type: "address" },
    { name: "publicFieldsHash", type: "bytes32" },
    { name: "validator", type: "address" },
    { name: "allocatorSignature", type: "bytes" },
    { name: "validatorSignature", type: "bytes" },
  ],
} as const;

/** AgentProofGate (contracts/src/proofs/zkpass/AgentProofGate.sol). */
export const AGENT_PROOF_GATE_ABI = [
  { type: "function", name: "account", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "principal", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "schemaId", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "grants", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
  { type: "function", name: "nextBinding", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  {
    type: "function",
    name: "grantSessionWithProof",
    stateMutability: "nonpayable",
    inputs: [
      ZKPASS_PROOF_TUPLE,
      { name: "agent", type: "address" },
      { name: "validAfter", type: "uint48" },
      { name: "validUntil", type: "uint48" },
      { name: "policyHash", type: "bytes32" },
      { name: "calls", type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "selector", type: "bytes4" }] },
      { name: "limits", type: "tuple[]", components: [{ name: "token", type: "address" }, { name: "perCall", type: "uint128" }, { name: "daily", type: "uint128" }] },
    ],
    outputs: [{ name: "receiptId", type: "bytes32" }],
  },
] as const;

export const EXTERNAL_PROOF_REGISTRY_ABI = [
  {
    type: "function",
    name: "receiptIdOf",
    stateMutability: "pure",
    inputs: [{ name: "binding", type: "bytes32" }, { name: "schemaId", type: "bytes32" }],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function",
    name: "getReceipt",
    stateMutability: "view",
    inputs: [{ name: "receiptId", type: "bytes32" }],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "provider", type: "bytes32" },
          { name: "schemaId", type: "bytes32" },
          { name: "taskId", type: "bytes32" },
          { name: "uHash", type: "bytes32" },
          { name: "publicFieldsHash", type: "bytes32" },
          { name: "subject", type: "address" },
          { name: "consumer", type: "address" },
          { name: "registeredAt", type: "uint64" },
          { name: "consumedAt", type: "uint64" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "consume",
    stateMutability: "nonpayable",
    inputs: [{ name: "receiptId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "registerZkPass",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "p",
        type: "tuple",
        components: [
          { name: "taskId", type: "bytes32" },
          { name: "schemaId", type: "bytes32" },
          { name: "uHash", type: "bytes32" },
          { name: "recipient", type: "address" },
          { name: "publicFieldsHash", type: "bytes32" },
          { name: "validator", type: "address" },
          { name: "allocatorSignature", type: "bytes" },
          { name: "validatorSignature", type: "bytes" },
        ],
      },
      { name: "binding", type: "bytes32" },
      { name: "consumer", type: "address" },
    ],
    outputs: [{ name: "receiptId", type: "bytes32" }],
  },
  {
    type: "function",
    name: "isValidFor",
    stateMutability: "view",
    inputs: [
      { name: "binding", type: "bytes32" },
      { name: "schemaId", type: "bytes32" },
      { name: "subject", type: "address" },
      { name: "maxAge", type: "uint64" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;
