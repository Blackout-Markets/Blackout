import { type CoordinationKeyPair, EnvelopeError, open, seal, type Signer } from "@blackout/private-rfq";
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, concat, hexToBytes, size, slice, type Address, type Hex } from "viem";
import {
  bytesToField,
  fieldToBytes,
  fieldToHex,
  FIELD_MODULUS,
  hexToField,
  noteCommitment,
  ownerOf,
  randomField,
} from "./field";

/**
 * Shielded keys (KEY_MANAGEMENT_SPEC.md).
 *   spend secret  -> proves ownership and derives nullifiers. Never leaves the device.
 *   owner         =  Poseidon2(DOM_OWNER, spend secret). Public half of the shielded address.
 *   viewing key   -> X25519 key that decrypts notes sent to you. Can be shared for read-only access.
 * Both are derived from one wallet signature with HKDF-SHA256 under separate labels, so the wallet is the
 * recovery path: same wallet, same chain, same keys.
 */

export type ShieldedKeys = { spendSecret: bigint; owner: bigint; viewing: CoordinationKeyPair };
export type ShieldedAddress = { owner: bigint; viewingKey: Hex };
export type Note = { asset: bigint; amount: bigint; owner: bigint; blinding: bigint };

const enc = new TextEncoder();
const KEY_SALT = enc.encode("blackout/shielded-key/v1");

export const SHIELDED_DERIVE_TYPES = {
  DeriveShieldedKeys: [
    { name: "owner", type: "address" },
    { name: "purpose", type: "string" },
  ],
} as const;
export const SHIELDED_DERIVE_PURPOSE = "Derive my BLACKOUT shielded keys. Sign only on a BLACKOUT origin.";

export function shieldedKeysFromSignature(signature: Hex, wallet: Address): ShieldedKeys {
  const ikm = hexToBytes(signature);
  if (ikm.length < 64) throw new Error("signature too short for key derivation");
  const who = wallet.toLowerCase();
  const spendBytes = hkdf(sha256, ikm, KEY_SALT, enc.encode(`spend:${who}`), 64);
  let s = 0n;
  for (const b of spendBytes) s = (s << 8n) | BigInt(b);
  const viewSecret = hkdf(sha256, ikm, KEY_SALT, enc.encode(`view:${who}`), 32);
  return fromSecrets(s % FIELD_MODULUS, viewSecret);
}

export function randomShieldedKeys(): ShieldedKeys {
  return fromSecrets(randomField(), crypto.getRandomValues(new Uint8Array(32)));
}

function fromSecrets(spendSecret: bigint, viewSecret: Uint8Array): ShieldedKeys {
  return {
    spendSecret,
    owner: ownerOf(spendSecret),
    viewing: { secretKey: viewSecret, publicKey: bytesToHex(x25519.getPublicKey(viewSecret)) },
  };
}

export async function deriveShieldedKeys(s: Signer, chainId: number): Promise<ShieldedKeys> {
  const signature = await s.signTypedData({
    domain: { name: "BLACKOUT Shielded", version: "1", chainId },
    types: SHIELDED_DERIVE_TYPES,
    primaryType: "DeriveShieldedKeys",
    message: { owner: s.address, purpose: SHIELDED_DERIVE_PURPOSE },
  });
  return shieldedKeysFromSignature(signature, s.address);
}

export const addressOf = (k: ShieldedKeys): ShieldedAddress => ({ owner: k.owner, viewingKey: k.viewing.publicKey });

/** 64-byte shareable address: owner field || X25519 viewing key. Contains no secret. */
export function encodeAddress(a: ShieldedAddress): Hex {
  return concat([fieldToHex(a.owner), a.viewingKey]);
}

export function decodeAddress(h: Hex): ShieldedAddress {
  if (size(h) !== 64) throw new Error("shielded address must be 64 bytes");
  return { owner: hexToField(slice(h, 0, 32)), viewingKey: slice(h, 32, 64) };
}

export const commitmentOf = (n: Note) => noteCommitment(n.asset, n.amount, n.owner, n.blinding);

export function newNote(to: ShieldedAddress, asset: bigint, amount: bigint): Note {
  return { asset, amount, owner: to.owner, blinding: randomField() };
}

/**
 * Note ciphertext for the recipient's viewing key: fixed-size plaintext (asset, amount, blinding = 96 bytes),
 * associated data = the output commitment, so a ciphertext cannot be re-attached to another commitment.
 * Wire format: ephemeral X25519 key (32) || nonce (24) || ciphertext+tag (112) = 168 bytes.
 */
export function encryptNote(n: Note, viewingKey: Hex): Hex {
  const plain = new Uint8Array(96);
  plain.set(fieldToBytes(n.asset), 0);
  plain.set(fieldToBytes(n.amount), 32);
  plain.set(fieldToBytes(n.blinding), 64);
  const env = seal(viewingKey, plain, fieldToBytes(commitmentOf(n)));
  return concat([env.ephemeralPublicKey, env.ciphertext]);
}

/** Returns the note if it is addressed to `keys` and matches `commitment`, otherwise null. */
export function decryptNote(keys: ShieldedKeys, data: Hex, commitment: bigint): Note | null {
  if (size(data) < 32 + 24 + 16) return null;
  let plain: Uint8Array;
  try {
    plain = open(
      keys.viewing,
      { ephemeralPublicKey: slice(data, 0, 32), ciphertext: slice(data, 32) },
      fieldToBytes(commitment),
    );
  } catch (e) {
    if (e instanceof EnvelopeError) return null;
    throw e;
  }
  if (plain.length !== 96) return null;
  const note: Note = {
    asset: bytesToField(plain.subarray(0, 32)),
    amount: bytesToField(plain.subarray(32, 64)),
    owner: keys.owner,
    blinding: bytesToField(plain.subarray(64, 96)),
  };
  return commitmentOf(note) === commitment ? note : null;
}

/**
 * Selective disclosure of one note (Auditor View, brief §9.6): the opening of a single commitment. Anyone can
 * check it against the on-chain NewCommitment event. It reveals nothing about other notes and grants no
 * spending power (the spend secret is not included).
 */
export type Disclosure = {
  chainId: number;
  vault: Address;
  leafIndex: number;
  commitment: Hex;
  asset: Hex;
  amount: string;
  owner: Hex;
  blinding: Hex;
};

export function discloseNote(n: Note, leafIndex: number, chainId: number, vault: Address): Disclosure {
  return {
    chainId,
    vault,
    leafIndex,
    commitment: fieldToHex(commitmentOf(n)),
    asset: fieldToHex(n.asset),
    amount: n.amount.toString(),
    owner: fieldToHex(n.owner),
    blinding: fieldToHex(n.blinding),
  };
}

/** Checks the opening only; the caller must still match `commitment` and `leafIndex` with the chain. */
export function checkDisclosure(d: Disclosure): boolean {
  const n: Note = {
    asset: hexToField(d.asset),
    amount: BigInt(d.amount),
    owner: hexToField(d.owner),
    blinding: hexToField(d.blinding),
  };
  return fieldToHex(commitmentOf(n)) === d.commitment.toLowerCase();
}
