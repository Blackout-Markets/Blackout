import { BarretenbergSync } from "@aztec-foundation/bb.js";
import { bytesToHex, hexToBytes, type Hex } from "viem";

/**
 * BN254 scalar field helpers and the Poseidon2 sponge used by the transact circuit.
 * Poseidon2 comes from Barretenberg (the same implementation the prover uses); no hash is reimplemented
 * here. Values are locked against the Noir circuit by test vectors.
 */

export const FIELD_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export const DOM_OWNER = 1n;
export const DOM_NOTE = 2n;
export const DOM_NULLIFIER = 3n;

export function toField(x: bigint): bigint {
  const r = x % FIELD_MODULUS;
  return r < 0n ? r + FIELD_MODULUS : r;
}

export function fieldToBytes(x: bigint): Uint8Array {
  if (x < 0n || x >= FIELD_MODULUS) throw new RangeError("not a field element");
  const out = new Uint8Array(32);
  let v = x;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function bytesToField(b: Uint8Array): bigint {
  let v = 0n;
  for (const byte of b) v = (v << 8n) | BigInt(byte);
  if (v >= FIELD_MODULUS) throw new RangeError("not a canonical field element");
  return v;
}

export const fieldToHex = (x: bigint): Hex => bytesToHex(fieldToBytes(x));
export const hexToField = (h: Hex): bigint => bytesToField(hexToBytes(h));

/** Uniform field element: 64 random bytes reduced mod p (bias < 2^-250). */
export function randomField(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(64));
  let v = 0n;
  for (const byte of b) v = (v << 8n) | BigInt(byte);
  return v % FIELD_MODULUS;
}

let bb: BarretenbergSync | null = null;

/** Load the Barretenberg WASM once. Every hash call below needs it. */
export async function initHash(): Promise<void> {
  if (!bb) bb = await BarretenbergSync.initSingleton();
}

export function poseidon2(inputs: bigint[]): bigint {
  if (!bb) throw new Error("call initHash() first");
  return bytesToField(bb.poseidon2Hash({ inputs: inputs.map(fieldToBytes) }).hash);
}

export const ownerOf = (spendSecret: bigint) => poseidon2([DOM_OWNER, spendSecret]);
export const noteCommitment = (asset: bigint, amount: bigint, owner: bigint, blinding: bigint) =>
  poseidon2([DOM_NOTE, asset, amount, owner, blinding]);
export const nullifierOf = (spendSecret: bigint, commitment: bigint, leafIndex: bigint) =>
  poseidon2([DOM_NULLIFIER, spendSecret, commitment, leafIndex]);
export const hashPair = (l: bigint, r: bigint) => poseidon2([l, r]);
