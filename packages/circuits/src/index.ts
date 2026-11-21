import { Barretenberg, type BackendType, UltraHonkBackend } from "@aztec-foundation/bb.js";
import {
  CommitmentTree,
  FIELD_MODULUS,
  fieldToBytes,
  fieldToHex,
  commitmentOf,
  nullifierOf,
  ownerOf,
  poseidon2,
  PROVER_SRS_SIZE,
  type CompiledCircuit,
  type Note,
  TREE_DEPTH,
} from "@blackout/shielded";
import { secp256k1 } from "@noble/curves/secp256k1";
import { Noir } from "@noir-lang/noir_js";
import { bytesToHex, hexToBytes, keccak256, stringToHex, type Hex } from "viem";

/**
 * M4b/M4c proof circuits (circuits/{funding,authorization,eligibility,price_limit}): witness builders that mirror each circuit's
 * hashing, plus a generic UltraHonk prover for the EVM verifiers. Spec: docs/PROOF_CIRCUITS_SPEC.md.
 * Hash constants are locked against the Noir circuits by test vectors (the prover rejects any mismatch, since
 * every builder also returns the public inputs it expects the circuit to output).
 */

export const DOM_POLICY = 4n;
export const DOM_ACTION = 5n;
export const DOM_CREDENTIAL = 6n;
export const DOM_KEY = 7n;
export const DOM_LIMIT = 8n;

const MAX128 = 2n ** 128n;
const MAX64 = 2n ** 64n;

type Inputs = Record<string, string | string[] | string[][]>;
export type CircuitPlan = { inputs: Inputs; publicInputs: Hex[] };

const s = (x: bigint) => fieldToHex(x);
const bytes = (b: Uint8Array) => Array.from(b, (x) => x.toString());

function inRange(x: bigint, max: bigint, what: string) {
  if (x < 0n || x >= max) throw new RangeError(`${what} out of range`);
}

/** A field id for a 32-byte value that may exceed the field (agreement ids, terms hashes): keccak mod p. */
export const contextOf = (id: Hex): bigint => BigInt(keccak256(id)) % FIELD_MODULUS;

// ── keys and signatures (issuers, principals) ───────────────────

export type SignerKey = { secretKey: Uint8Array; x: Uint8Array; y: Uint8Array; id: bigint };

export function signerFromSecret(secretKey: Uint8Array): SignerKey {
  const pub = secp256k1.getPublicKey(secretKey, false); // 0x04 || x || y
  const x = pub.slice(1, 33);
  const y = pub.slice(33, 65);
  return { secretKey, x, y, id: keyIdOf(x, y) };
}

export const randomSigner = () => signerFromSecret(secp256k1.utils.randomPrivateKey());

const limbs = (b: Uint8Array): [bigint, bigint] => {
  const v = BigInt(bytesToHex(b));
  return [v >> 128n, v & (MAX128 - 1n)];
};

/** Poseidon2(DOM_KEY, x_hi, x_lo, y_hi, y_lo), same as blackout_lib::key_id. */
export function keyIdOf(x: Uint8Array, y: Uint8Array): bigint {
  return poseidon2([DOM_KEY, ...limbs(x), ...limbs(y)]);
}

/** ECDSA-secp256k1 over the raw 32-byte digest (low-s, no prefix), as blackout_lib::signed_by checks it. */
export function signDigest(key: SignerKey, digest: bigint): Uint8Array {
  return secp256k1.sign(fieldToBytes(digest), key.secretKey, { prehash: false, lowS: true }).toCompactRawBytes();
}

// ── funding ─────────────────────────────────────────────────────

export type FundingNote = { note: Note; leafIndex: number; spendSecret: bigint };

/**
 * Proves sum(notes) >= threshold under `tree.root()` without revealing the notes or the total. At most two notes;
 * consolidate first (a private transfer) if more are needed. The public inputs carry each note's vault nullifier
 * (0 for padding / zero-value slots), so the proof is rejected once a counted note is spent (INTERNAL_AUDIT BO-06).
 */
export function planFunding(p: {
  tree: CommitmentTree;
  asset: bigint;
  threshold: bigint;
  context: bigint;
  notes: FundingNote[];
}): CircuitPlan & { root: bigint; nullifiers: [bigint, bigint] } {
  if (p.notes.length === 0 || p.notes.length > 2) throw new Error("funding takes one or two notes");
  inRange(p.threshold, MAX128, "threshold");
  let total = 0n;
  for (const n of p.notes) {
    if (n.note.asset !== p.asset) throw new Error("note asset differs");
    if (n.note.owner !== ownerOf(n.spendSecret)) throw new Error("spend secret does not own the note");
    total += n.note.amount;
  }
  if (p.notes.length === 2 && p.notes[0]!.leafIndex === p.notes[1]!.leafIndex) throw new Error("duplicate note");
  if (total < p.threshold) throw new Error("insufficient shielded funds for this threshold");
  const zero = Array<bigint>(TREE_DEPTH).fill(0n);
  const slots = [0, 1].map((i) => p.notes[i]);
  const root = p.tree.root();
  const nullifiers = slots.map((n) =>
    n && n.note.amount !== 0n ? nullifierOf(n.spendSecret, commitmentOf(n.note), BigInt(n.leafIndex)) : 0n,
  ) as [bigint, bigint];
  return {
    root,
    nullifiers,
    inputs: {
      root: s(root),
      asset: s(p.asset),
      threshold: s(p.threshold),
      context: s(p.context),
      nullifiers: nullifiers.map(s),
      amount: slots.map((n) => s(n?.note.amount ?? 0n)),
      secret: slots.map((n) => s(n?.spendSecret ?? 0n)),
      blinding: slots.map((n) => s(n?.note.blinding ?? 0n)),
      index: slots.map((n, i) => s(BigInt(n?.leafIndex ?? i))),
      path: slots.map((n) => (n ? p.tree.path(n.leafIndex) : zero).map(s)),
    },
    publicInputs: [root, p.asset, p.threshold, p.context, ...nullifiers].map(s),
  };
}

// ── agent authorization ─────────────────────────────────────────

export type AgentPolicy = { agent: bigint; asset: bigint; maxAmount: bigint; expiry: bigint; salt: bigint };
export type AgentAction = { asset: bigint; amount: bigint; deadline: bigint; context: bigint };

export const policyHash = (p: AgentPolicy) =>
  poseidon2([DOM_POLICY, p.agent, p.asset, p.maxAmount, p.expiry, p.salt]);
export const actionHash = (a: AgentAction) => poseidon2([DOM_ACTION, a.asset, a.amount, a.deadline, a.context]);

/** The principal signs a policy once; the agent keeps `{ policy, signature }` and proves actions against it. */
export function grantPolicy(principal: SignerKey, policy: AgentPolicy) {
  return { policy, principalX: principal.x, principalY: principal.y, signature: signDigest(principal, policyHash(policy)) };
}
export type PolicyGrant = ReturnType<typeof grantPolicy>;

export function planAuthorization(grant: PolicyGrant, action: AgentAction): CircuitPlan {
  const { policy } = grant;
  if (action.asset !== policy.asset) throw new Error("action asset outside policy");
  inRange(action.amount, MAX128, "amount");
  inRange(policy.maxAmount, MAX128, "maxAmount");
  inRange(action.deadline, MAX64, "deadline");
  inRange(policy.expiry, MAX64, "expiry");
  if (action.amount > policy.maxAmount) throw new Error("amount above policy limit");
  if (action.deadline > policy.expiry) throw new Error("deadline after policy expiry");
  const principal = keyIdOf(grant.principalX, grant.principalY);
  return {
    inputs: {
      principal: s(principal),
      agent: s(policy.agent),
      action_hash: s(actionHash(action)),
      principal_x: bytes(grant.principalX),
      principal_y: bytes(grant.principalY),
      policy_sig: bytes(grant.signature),
      policy_asset: s(policy.asset),
      max_amount: s(policy.maxAmount),
      expiry: s(policy.expiry),
      salt: s(policy.salt),
      amount: s(action.amount),
      deadline: s(action.deadline),
      context: s(action.context),
    },
    publicInputs: [principal, policy.agent, actionHash(action)].map(s),
  };
}

// ── eligibility (mock-issuer credentials) ───────────────────────

/** Credential type ids: keccak(label) mod p. Development types only; no legal rule is encoded here. */
export const credentialType = (label: string) => BigInt(keccak256(stringToHex(label))) % FIELD_MODULUS;

export type Credential = { subject: bigint; credType: bigint; level: bigint; expiry: bigint; salt: bigint };

export const credentialHash = (c: Credential) =>
  poseidon2([DOM_CREDENTIAL, c.subject, c.credType, c.level, c.expiry, c.salt]);

export function issueCredential(issuer: SignerKey, c: Credential) {
  inRange(c.level, MAX64, "level");
  inRange(c.expiry, MAX64, "expiry");
  return { credential: c, issuerX: issuer.x, issuerY: issuer.y, signature: signDigest(issuer, credentialHash(c)) };
}
export type IssuedCredential = ReturnType<typeof issueCredential>;

export function planEligibility(
  issued: IssuedCredential,
  subjectSecret: bigint,
  predicate: { minLevel: bigint; validUntil: bigint; context: bigint },
): CircuitPlan {
  const c = issued.credential;
  if (ownerOf(subjectSecret) !== c.subject) throw new Error("not the credential subject");
  if (c.level < predicate.minLevel) throw new Error("level below predicate");
  if (c.expiry < predicate.validUntil) throw new Error("credential expires too early");
  const issuer = keyIdOf(issued.issuerX, issued.issuerY);
  const pub = [issuer, c.subject, c.credType, predicate.minLevel, predicate.validUntil, predicate.context];
  return {
    inputs: {
      issuer: s(issuer),
      subject: s(c.subject),
      cred_type: s(c.credType),
      min_level: s(predicate.minLevel),
      valid_until: s(predicate.validUntil),
      context: s(predicate.context),
      issuer_x: bytes(issued.issuerX),
      issuer_y: bytes(issued.issuerY),
      sig: bytes(issued.signature),
      subject_secret: s(subjectSecret),
      level: s(c.level),
      expiry: s(c.expiry),
      salt: s(c.salt),
    },
    publicInputs: pub.map(s),
  };
}

// ── private price limit (M4c) ───────────────────────────────

/** 0 = buy (oracle price must be <= limit), 1 = sell (oracle price must be >= limit). */
export type PriceSide = 0 | 1;
export type PriceLimit = { side: PriceSide; limit: bigint; context: bigint; salt: bigint };

/** Poseidon2(DOM_LIMIT, side, limit, context, salt): what the agreement commits to; the limit never goes onchain. */
export const limitCommitment = (l: PriceLimit) => poseidon2([DOM_LIMIT, BigInt(l.side), l.limit, l.context, l.salt]);

export const limitSatisfied = (l: PriceLimit, price: bigint) => (l.side === 0 ? price <= l.limit : price >= l.limit);

/** Proves the committed limit is satisfied by `price` (an oracle answer, feed decimals) without revealing it. */
export function planPriceLimit(l: PriceLimit, price: bigint): CircuitPlan & { commitment: bigint } {
  inRange(l.limit, MAX128, "limit");
  inRange(price, MAX128, "price");
  if (l.side !== 0 && l.side !== 1) throw new Error("side must be 0 (buy) or 1 (sell)");
  if (!limitSatisfied(l, price)) throw new Error("price does not satisfy the limit");
  const commitment = limitCommitment(l);
  return {
    commitment,
    inputs: {
      commitment: s(commitment),
      side: s(BigInt(l.side)),
      price: s(price),
      context: s(l.context),
      limit: s(l.limit),
      salt: s(l.salt),
    },
    publicInputs: [commitment, BigInt(l.side), price, l.context].map(s),
  };
}

// ── prover ──────────────────────────────────────────────────────

/** Noir witness generation + UltraHonk proving (keccak transcript, ZK) for one circuit's EVM verifier. */
export class CircuitProver {
  private constructor(
    private readonly noir: Noir,
    private readonly backend: UltraHonkBackend,
    private readonly api: Barretenberg,
  ) {}

  /** The ECDSA circuits have 2^16 rows, so the 2^17-point SRS used for transact is enough for all of them. */
  static async create(
    circuit: CompiledCircuit,
    opts: { threads?: number; logger?: (msg: string) => void; backend?: BackendType } = {},
  ): Promise<CircuitProver> {
    const api = await Barretenberg.new({ srsSize: PROVER_SRS_SIZE, ...opts });
    return new CircuitProver(new Noir(circuit), new UltraHonkBackend(circuit.bytecode, api), api);
  }

  async prove(plan: CircuitPlan): Promise<{ proof: Hex; publicInputs: Hex[] }> {
    const { witness } = await this.noir.execute(plan.inputs);
    const { proof, publicInputs } = await this.backend.generateProof(witness, { verifierTarget: "evm" });
    const pi = publicInputs.map((x) => fieldToHex(BigInt(x)));
    if (pi.join() !== plan.publicInputs.join()) throw new Error("prover public inputs differ from the plan");
    return { proof: bytesToHex(proof), publicInputs: pi };
  }

  async verify(proof: Hex, publicInputs: Hex[]): Promise<boolean> {
    return this.backend.verifyProof({ proof: hexToBytes(proof), publicInputs }, { verifierTarget: "evm" });
  }

  async destroy(): Promise<void> {
    await this.api.destroy();
  }
}
