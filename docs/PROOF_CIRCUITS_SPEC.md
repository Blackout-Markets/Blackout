# Proof circuits spec (M4b, M4c)

Status: M4b. Circuits `circuits/{lib,funding,authorization,eligibility}`, SDK `packages/circuits`
(`@blackout/circuits`), verifiers `contracts/src/proofs/verifiers/*Honk.sol` (generated, do not edit),
`FundingVerifier.sol`, `FundingCondition.sol`. Toolchain: nargo 1.0.0, bb 6.0.0, UltraHonk ZK with keccak transcript.
Rebuild: `pnpm --filter @blackout/circuits circuits:build`, then `fixtures` (contracts/test/fixtures/proofs.json).

All three reuse the M3 primitives: Poseidon2 from noir-lang/poseidon v0.4.0, `owner = H(1, spend_secret)`,
`note = H(2, asset, amount, owner, blinding)`, the depth-20 tree. New domain tags: POLICY 4, ACTION 5, CREDENTIAL 6,
KEY 7. Signatures are ECDSA-secp256k1, low-s, over the raw 32-byte big-endian digest of a Poseidon2 hash (no
Ethereum prefix). A key is named by `keyId = H(7, x_hi, x_lo, y_hi, y_lo)` (128-bit limbs).

`context` is a field id of the deal the proof is for: `keccak256(id) mod p`, typically the M2 RFQ terms hash. It
cannot be the settlement id, since that id is derived from the agreement, which commits to the proof statement.

## Funding — `blackout.proof.funding.v2`

Public `[root, asset, threshold, context, nullifier0, nullifier1]`. Private: up to two notes (amount, spend secret, blinding, leaf, path).

- each non-zero note is in the tree under `root` and owned by the prover; a zero slot is padding
- the two leaves differ; amounts and threshold are < 2^128; `sum >= threshold`
- `nullifier_i` is the note's vault nullifier `H(3, spend_secret, commitment, leaf_index)`, or 0 for a zero slot

Reveals: asset, threshold, the root used, and the nullifiers of the counted notes (which links this proof to the
later spend of those notes). Hides: total, notes, owner, positions.

Onchain: `FundingVerifier` (the registered verifier) refuses unless `ShieldedVault.isKnownRoot(root)`; otherwise
anyone could prove funds in a tree they made up. `FundingCondition` (params `(asset, threshold, context)`) is met
while a bound record is valid and its root is still in the vault's root history. `bind(publicInputs)` is
permissionless and accepts only registry-valid proofs; a live binding cannot be replaced. Both refuse / go false as
soon as a non-zero nullifier is spent in the vault (INTERNAL_AUDIT BO-06), so the statement is about current funds.

Limits: nothing is locked, so the notes can be spent after proving; the condition then stops being met. v1 (four
public inputs, no nullifiers) is retired: it accepted already-spent notes. Use escrow when funds must be held. Two notes per proof: consolidate first.

## Agent authorization — `blackout.proof.agent-authorization.v1`

Public `[principal, agent, action_hash]`. The principal signs once, offline:
`policy = H(4, agent, asset, max_amount, expiry, salt)`. The agent holds the policy and signature and proves each
`action_hash = H(5, asset, amount, deadline, context)` against it:

- `keyId(principal key) == principal`, signature over `policy` verifies
- action asset == policy asset, `amount <= max_amount` (< 2^128), `deadline <= expiry` (< 2^64)

Reveals: principal key id, agent, the action hash (the counterparty computes it from terms). Hides: the policy (limit,
expiry, salt) and the principal's public key. Use with `ProofCondition` (all public inputs are known up front).

Limits: no revocation of a signed policy before its expiry in v1; the policy is not bound to a chain.

## Eligibility — `blackout.proof.eligibility.v1`

Public `[issuer, subject, cred_type, min_level, valid_until, context]`. Issuer signs
`credential = H(6, subject, cred_type, level, expiry, salt)`. The prover shows:

- `keyId(issuer key) == issuer`, signature verifies
- `owner_of(subject_secret) == subject` (the holder, not anyone with a copy)
- `level >= min_level`, `expiry >= valid_until` (both < 2^64)

Reveals: issuer id, subject (a shielded owner, pseudonymous), type, the predicate. Hides: level, expiry.
Provider-agnostic: the accepted issuer is whatever key id the agreement names. Development uses mock issuers;
no legal or KYC rule is encoded. Revocation is out of scope for v1. Type ids: `credentialType(label)` =
`keccak256(label) mod p`.

## Private price limit — `blackout.proof.price-limit.v1` (M4c prototype)

Circuit `circuits/price_limit`. Public inputs `[commitment, side, price, context]`; private `limit, salt`.

- `commitment = Poseidon2(DOM_LIMIT=8, side, limit, context, salt)`. side and context are inside it, so a commitment cannot be reused for another deal or flipped from buy to sell.
- side 0 (buy): `price <= limit`; side 1 (sell): `price >= limit`. Both fit 128 bits, integers in feed decimals.
- Onchain: `PriceLimitCondition.bind(publicInputs, feed, roundId, maxAge)` requires the proof valid in the ProofRegistry, `price == feed.getRoundData(roundId).answer`, and the round younger than maxAge. It records the round's `updatedAt` (forward only). `isMet(params = (feed, commitment, side, context, maxAge))` holds while that observation is younger than maxAge.
- Semantics: the limit was crossed at a recent oracle observation, not at the current block.
- Leakage: the proven price is public, so the limit is bounded by it (buy: limit >= price). Nothing else.
- Limits: needs a feed exposing `getRoundData` (Chainlink AggregatorV3 shape). One proof per observed price; a new price needs a new proof (~0.07 s). The local deploy uses a push-anyone MockPriceFeed — never on a real network.

## Composite conditions (M4c) — `CompositeCondition`

`params = abi.encode(uint8 op, uint8 k, Child[] children)`, `Child = (ICondition module, bytes params)`; op AND=0, OR=1 (k=0), THRESHOLD=2 (1 <= k <= n). A child whose module is the CompositeCondition itself is a nested node.

- Whole tree is validated before any leaf runs: shape, max 8 children, max depth 4, and every leaf allowlisted in the SettlementFactory. Delisting a leaf makes composites using it unmet (delays, never traps: refund needs no condition).
- A reverting leaf counts as false, so OR/THRESHOLD branches survive one source being down. Evaluation short-circuits.
- `explain(id, params)` returns the top-level result plus a bitmap of which children hold, for UIs and receipts.
- `DeadlineCondition(notAfter)` added for "A before T" branches.
- Brief §10.3 example (AND of funding, eligibility, authorization, price limit, deadline) is test_briefExampleSettlesOnlyWhenAllHold in contracts/test/CompositeCondition.t.sol.

## Cost (local, M-series laptop, bb.js 6.0.0)

| circuit       | rows  | prove   | proof bytes | registry submit gas |
|---------------|-------|---------|-------------|---------------------|
| funding       | 2^14  | ~0.2 s  | 8000        | ~3.6M               |
| authorization | 2^16  | ~0.4 s  | 8768        | ~3.8M               |
| eligibility   | 2^16  | ~0.4 s  | 8768        | ~3.8M               |

All fit the 2^17-point SRS the browser prover already loads for transact.
