# Key management spec (T3)

Code: `packages/shielded/src/keys.ts`, `packages/shielded/src/wallet.ts`.

## Keys

| Key | Type | Purpose | Leaves the device? |
| --- | --- | --- | --- |
| Spend secret | field element | proves ownership, derives nullifiers | never |
| Owner | `H(1, spend secret)` | public half of the shielded address | yes, in addresses |
| Viewing key | X25519 key pair | decrypts notes sent to you; seals your note backup | only if the user shares it |

Shielded address = `owner (32 bytes) || viewing public key (32 bytes)`, 64 bytes, safe to publish.

## Derivation

The user signs one EIP-712 message with their wallet:

```
domain  { name: "BLACKOUT Shielded", version: "1", chainId }
type    DeriveShieldedKeys { owner: address, purpose: string }
purpose "Derive my BLACKOUT shielded keys. Sign only on a BLACKOUT origin."
```

The 65-byte signature is input keying material for HKDF-SHA256 (`@noble/hashes`):

```
salt = "blackout/shielded-key/v1"
spend secret = HKDF(sig, salt, "spend:<wallet lowercase>", 64 bytes) mod p
viewing key  = HKDF(sig, salt, "view:<wallet lowercase>", 32 bytes)  -> X25519
```

- 64 bytes reduced mod p keeps the bias below 2^-250.
- Separate labels keep the spend and viewing keys independent.
- The domain includes the chain id, so keys differ per chain.
- The signature is never sent anywhere. Wallets must sign deterministically (RFC 6979); the UI must re-derive and
  compare the owner before trusting a derived key, as Private Coordination already does.
- Agents that hold their own key material can use `randomShieldedKeys()` instead.

## Recovery

Same wallet + same chain id = same keys. Notes are then recovered by rescanning `NewCommitment` events from the
vault's deploy block and trial-decrypting each ciphertext. No server holds anything needed for recovery.

If the wallet is lost, the shielded funds are lost. There is no recovery key, by design.

## Local note store (brief §9.7)

`ShieldedWallet.exportEncrypted()` seals the owned notes (leaf index, asset, amount, blinding) to the wallet's own
viewing key with the same X25519 / XChaCha20-Poly1305 envelope, associated data `"blackout/note-store/v1"`. The blob
can be kept locally or backed up anywhere; only the viewing key opens it. The spend secret is never stored: it is
re-derived from the wallet signature.

The BLACKOUT backend never receives note secrets, spend secrets or viewing keys in plaintext.

## Disclosure (brief §9.6)

| View | Who | How |
| --- | --- | --- |
| Owner | the user | spend secret + viewing key: full history |
| Counterparty | the other side of a trade | receives only the note ciphertext addressed to them |
| Auditor | chosen by the user | `discloseNote()`: the opening of one commitment (asset, amount, owner, blinding, leaf index). Checkable against the chain with `checkDisclosure()`. Reveals that note only and grants no spending power. Sharing the viewing key instead gives read-only access to every note sent to that address. |
| Public | anyone | commitments, nullifiers, ciphertexts, deposit and withdrawal amounts |

There is no master viewing key and no backdoor. Every disclosure is an action by the note owner.

Known limits for review:

- A viewing key, once shared, cannot be revoked; it reads all past and future notes to that address. Per-note
  disclosure is the default for that reason.
- An auditor cannot learn from a single disclosure whether the note was later spent (that needs the spend secret).
  Proving "unspent at time T" is a T4 proof type.
