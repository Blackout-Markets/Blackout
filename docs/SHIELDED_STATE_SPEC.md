# Shielded state spec (T3)

Source of truth: `circuits/transact/src/main.nr`, `contracts/src/shielded/ShieldedVault.sol`,
`packages/shielded/src`. This document explains them; where they disagree, the code wins and this file is wrong.

## Objects

All values are BN254 scalar field elements. `H` is Poseidon2 (`noir-lang/poseidon` v0.4.0, sponge over the inputs).

```
owner      = H(1, spend_secret)
note       = { asset, amount, owner, blinding }
commitment = H(2, asset, amount, owner, blinding)
nullifier  = H(3, spend_secret, commitment, leaf_index)
node       = H(left, right)
```

- `asset` is the ERC-20 address as an integer. One pool holds every asset; notes of different assets never mix.
- `amount` is in token units, range-checked to 128 bits in the circuit.
- `blinding` is a uniform random field element, so equal notes have unrelated commitments.
- The leading 1 / 2 / 3 are domain tags, so an owner can never be confused with a commitment or a nullifier.
- Including `leaf_index` makes every nullifier unique even if the same note were inserted twice.

## Commitment tree

- Binary Merkle tree, depth 20 (1,048,576 leaves), append-only, empty leaf = 0.
- Empty root `0x1c8c3ca0…a24755` is a constant in `ShieldedVault.EMPTY_ROOT`, printed by the circuit test and checked
  by the SDK tests.
- Leaves are appended two at a time (the two outputs of a transact) at `nextIndex`, which is always even.
- The contract keeps the last 64 roots. A spend may prove membership against any of them.
- The contract never hashes. Each proof also shows that writing the two new commitments into the empty pair slot
  `nextIndex / 2` turns `currentRoot` into `postRoot`, and the contract stores `postRoot`.

## The transact statement

Public inputs, in verifier order:

| # | Input | Set by |
| --- | --- | --- |
| 0 | `root` | caller, must be a known root |
| 1 | `pre_root` | contract: `currentRoot()` |
| 2 | `post_root` | caller, stored after success |
| 3 | `insert_pair_index` | contract: `nextIndex / 2` |
| 4 | `public_amount` | contract, from `extAmount` (negative values as `p - x`) |
| 5 | `public_asset` | contract: token address, or 0 for a private transfer |
| 6 | `ext_data_hash` | contract: `keccak256(abi.encode(chainid, vault, extData)) mod p` |
| 7, 8 | `nullifiers` | caller |
| 9, 10 | `out_commitments` | caller |

The circuit proves:

1. Each input note opens to a commitment whose nullifier is the public one.
2. Each input with a non-zero amount is in the tree under `root` (zero-value inputs are padding).
3. The two nullifiers differ.
4. Each output commitment opens with the shared `asset`.
5. `sum(inputs) + public_amount == sum(outputs)`, every amount below 2^128.
6. If `public_amount != 0`, then `asset == public_asset`.
7. The pair slot was empty under `pre_root` and holds the outputs under `post_root`.

`ext_data_hash` binds recipient, amount, token and both note ciphertexts to the proof, and also the chain id and
the vault address, so a proof cannot be front-run, redirected, or replayed against another deployment.

## Operations (brief §9.5)

| Operation | Inputs | `extAmount` | Public |
| --- | --- | --- | --- |
| DEPOSIT | none (padding) | `+x` | amount, asset, depositor |
| TRANSFER | 1 or 2 notes | 0 | nothing beyond nullifiers, commitments, ciphertexts |
| WITHDRAW | 1 or 2 notes | `-x` | amount, asset, recipient |
| LOCK, SETTLE | not in this milestone | | |

LOCK and SETTLE (shielded settlement of an accepted RFQ) are the next step. Until then, accepted RFQs settle
through the public T1 escrow and the UI says so.

## Contract rules

- Rejects: unknown `root`, spent or duplicate nullifier, `|extAmount| >= 2^127`, a token on a private transfer, no
  token on a deposit or withdrawal, deposits above the per-asset cap or for an asset with cap 0, a withdrawal with
  no recipient, a full tree, and any proof the verifier rejects (also when the verifier reverts).
- Deposits pull exactly `extAmount` (fee-on-transfer tokens revert). Withdrawals pay after all state changes.
- The owner can only set deposit caps. Withdrawals do not depend on the owner or on a cap, so funds cannot be trapped.
- Events: `NewCommitment(commitment, index, encryptedOutput)` and `NewNullifier(nullifier)`. A private transfer emits
  exactly four vault events and no ERC-20 Transfer (`test_privateTransferEmitsNoAmountOrAsset`).

## Note delivery

Each output carries a 168-byte ciphertext for the recipient's viewing key: X25519 + HKDF-SHA256 +
XChaCha20-Poly1305 (`@noble`, same envelope as Private Coordination), plaintext `asset || amount || blinding`
(fixed 96 bytes), associated data = the output commitment. Recipients scan `NewCommitment` events, trial-decrypt, and
keep a note only if it reopens to the logged commitment.

## What the public can learn

- Deposits and withdrawals: amount, asset and the public address involved.
- Transfers: that a transfer happened, and when. Not the amount, asset, sender or recipient.
- Linkability: timing and amount correlation between a deposit and a later withdrawal of the same size are visible
  to anyone. Users should not withdraw exactly what they deposited right after depositing.

## Tests

- Circuit: `nargo test` (empty-root vector).
- SDK, `packages/shielded/test`: Poseidon2 vector, empty root vs contract constant, tree paths, key derivation,
  note encryption, disclosure, prove/verify, and prover-level negatives (value creation, ghost note membership,
  spending another user's note, asset swap).
- Contract, `contracts/test/ShieldedVault.t.sol` with real proofs: deposit, transfer, withdraw, double spend,
  replay, unknown root, out-of-order, tampered recipient / amount / ciphertext, forged commitment / post root /
  nullifier, other vault, caps, owner-only admin, withdraw after deposits close.
- Live: `pnpm --filter @blackout/shielded demo` against any RPC with a deployment (anvil run recorded in the M3
  report).
