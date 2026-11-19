import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { randomBytes } from "@noble/hashes/utils";
import { bytesToHex, concatBytes, hexToBytes, type Address, type Hex } from "viem";

/**
 * Envelope encryption for Private Coordination (brief §8.5). No custom primitives:
 *   X25519 ECDH (RFC 7748) -> HKDF-SHA256 (RFC 5869) -> XChaCha20-Poly1305 AEAD,
 * all from the audited @noble libraries. One fresh ephemeral key per envelope, a random 24-byte
 * nonce, and associated data that binds the ciphertext to its public header (rfq, offer, parties,
 * commitment, expiry), so a relay cannot move a valid ciphertext onto another offer.
 */

const enc = new TextEncoder();
const ENVELOPE_INFO = enc.encode("blackout/envelope/v1");
const KEY_SALT = enc.encode("blackout/coordination-key/v1");
const NONCE_LEN = 24;

export type CoordinationKeyPair = { secretKey: Uint8Array; publicKey: Hex };
export type Envelope = { ephemeralPublicKey: Hex; ciphertext: Hex };

export class EnvelopeError extends Error {}

function keyPair(secretKey: Uint8Array): CoordinationKeyPair {
  return { secretKey, publicKey: bytesToHex(x25519.getPublicKey(secretKey)) };
}

/**
 * Derive the X25519 coordination key from a wallet signature over a fixed, domain-separated message
 * (see `keyDerivationTypedData`). The signature is the key material: it is never sent anywhere.
 * Requires a wallet with deterministic (RFC 6979) signatures; the UI compares the re-derived public key
 * with the registered one and refuses to continue if they differ.
 */
export function coordinationKeyFromSignature(signature: Hex, owner: Address): CoordinationKeyPair {
  const ikm = hexToBytes(signature);
  if (ikm.length < 64) throw new EnvelopeError("signature too short for key derivation");
  return keyPair(hkdf(sha256, ikm, KEY_SALT, enc.encode(owner.toLowerCase()), 32));
}

/** Random coordination key, for agents that keep their own key material. */
export function randomCoordinationKey(): CoordinationKeyPair {
  return keyPair(randomBytes(32));
}

function sharedKey(ourSecret: Uint8Array, theirPublic: Uint8Array, ephPub: Uint8Array, recipientPub: Uint8Array) {
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(ourSecret, theirPublic);
  } catch {
    throw new EnvelopeError("invalid public key");
  }
  if (shared.every((b) => b === 0)) throw new EnvelopeError("low-order public key"); // RFC 7748 §6.1
  return hkdf(sha256, shared, concatBytes([ephPub, recipientPub]), ENVELOPE_INFO, 32);
}

function pub(hex: Hex): Uint8Array {
  const b = hexToBytes(hex);
  if (b.length !== 32) throw new EnvelopeError("public key must be 32 bytes");
  return b;
}

export function seal(recipientPublicKey: Hex, plaintext: Uint8Array, aad: Uint8Array): Envelope {
  const recipient = pub(recipientPublicKey);
  const eph = randomBytes(32);
  const ephPub = x25519.getPublicKey(eph);
  const key = sharedKey(eph, recipient, ephPub, recipient);
  const nonce = randomBytes(NONCE_LEN);
  const ct = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);
  return { ephemeralPublicKey: bytesToHex(ephPub), ciphertext: bytesToHex(concatBytes([nonce, ct])) };
}

/** Throws EnvelopeError on any corruption, wrong key or mismatched associated data. */
export function open(me: CoordinationKeyPair, envelope: Envelope, aad: Uint8Array): Uint8Array {
  const ephPub = pub(envelope.ephemeralPublicKey);
  const raw = hexToBytes(envelope.ciphertext);
  if (raw.length < NONCE_LEN + 16) throw new EnvelopeError("ciphertext too short");
  const key = sharedKey(me.secretKey, ephPub, ephPub, pub(me.publicKey));
  try {
    return xchacha20poly1305(key, raw.subarray(0, NONCE_LEN), aad).decrypt(raw.subarray(NONCE_LEN));
  } catch {
    throw new EnvelopeError("envelope failed authentication");
  }
}

export function sealJson(recipientPublicKey: Hex, value: unknown, aad: Uint8Array): Envelope {
  return seal(recipientPublicKey, enc.encode(JSON.stringify(value)), aad);
}

export function openJson(me: CoordinationKeyPair, envelope: Envelope, aad: Uint8Array): unknown {
  const bytes = open(me, envelope, aad);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new EnvelopeError("envelope plaintext is not JSON");
  }
}

export function randomSalt(): Hex {
  return bytesToHex(randomBytes(32));
}
