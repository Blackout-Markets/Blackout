# PROOF_CONDITION_SPEC

Status: M4 (T4 Proof-Native Settlement). Internally reviewed, unaudited.
Related: PROOF_CIRCUITS_SPEC.md (circuits and public inputs), RECEIPT_SPEC.md (receipts), ARCHITECTURE.md.

## 1. Model

A proof-gated settlement is an `AgreementEngine.Agreement` whose `conditions[]` include proof-backed condition
modules. The payer locks `amount` at `create`; the terms hash (payer, payee, asset, amount, deadline, salt,
conditions) is stored and every later call must present terms that hash to it (`TermsMismatch` otherwise).
`finalize` pays the payee only if every condition's `isMet(settlementId, params)` returns true at that block. A
condition that reverts counts as unmet. After `deadline` the only exit is `refund` to the payer.

Proofs are verified once, at submission, by `ProofRegistry`. Conditions read the stored record; they never verify
a SNARK themselves.

## 2. ProofRegistry

- `registerProofType(type, verifier)` (owner, via timelock): binds a type id to a verifier forever. A new circuit
  version is a new type id (`keccak256("blackout.proof.<name>.v<n>")`, see `packages/proofs/src/types.ts`).
- `setProofTypeActive(type, bool)` (owner): the kill switch. An inactive type makes every record of it invalid.
- `submit(type, proof, publicInputs, subject, expiresAt)` (anyone): runs the verifier; a false return or a revert
  is `InvalidProof`. `proofId = keccak256(type, keccak256(publicInputs))`. A live record cannot be overwritten
  (`AlreadyRecorded`); a revoked or expired one can be replaced (BO-01). If the verifier exposes `expiryOf`, the
  expiry is capped to it (e.g. credential expiry).
- `revoke(proofId)` (submitter only).
- `isValid(proofId)`: recorded, not revoked, `block.timestamp < expiresAt` (or no expiry), type active.

## 3. Condition modules

| Module | params | Met when |
|---|---|---|
| ProofCondition | `(bytes32 type, bytes32 publicSignalsHash)` | `registry.isValid(proofIdOf(type, psh))` |
| FundingCondition | `(bytes32 asset, bytes32 threshold, bytes32 context)` | a bound funding proof is valid, its vault root is still known, and none of its notes is spent |
| PriceLimitCondition | `(address feed, bytes32 commitment, uint8 side, bytes32 context, uint32 maxAge)` | a bound price-limit proof matches a real oracle round younger than `maxAge` |
| CompositeCondition | `abi.encode(uint8 op, uint8 k, Child[])` | AND / OR / k-of-n over allowlisted children, depth <= 4, <= 8 children |
| TimeCondition / DeadlineCondition | `uint64 t` | `now >= t` / `now <= t` |
| SettlementCondition | `bytes32 otherId` | the other settlement is Settled |
| AttestationCondition | `address attester` | the attester attested this settlement id |

Every module, including each child of a composite, must be allowlisted in `SettlementFactory` at `create`.

## 4. Binding

A ProofCondition is bound to one exact statement: the agreement commits to `keccak256(publicInputs)`, and that
commitment is part of the terms hash. A valid proof of any other statement, or the same statement under another
proof type, does not satisfy it. Funding and price-limit proofs are bound to a key (asset, threshold, context) or
(feed, commitment, side, context) through `bind`, because their root or oracle round is chosen after the agreement
exists; `context` is how a proof is tied to a specific deal.

## 5. Acceptance (brief §10, T4)

A proof-gated settlement cannot be finalized with any of the following. Each case leaves the funds escrowed and
the status Funded. Tests: `contracts/test/T4Acceptance.t.sol` (mock verifier, every case) and
`contracts/test/ProofCircuits.t.sol` (real UltraHonk proofs).

| Case | Mechanism | Test |
|---|---|---|
| Invalid proof | verifier false or revert -> `InvalidProof`, nothing recorded | `test_invalidProofCannotFinalize`, `test_tamperedStatementsRejected` |
| Expired proof | `isValid` false at `expiresAt` | `test_expiredProofCannotFinalize`, `test_eligibilityRecordExpiresWithCredential` |
| Wrong settlement binding | other statement's proofId; swapped terms -> `TermsMismatch` | `test_wrongBindingCannotFinalize`, `test_fundingNullifierCannotBeSwapped` |
| Wrong policy | other proof type; type disabled by governance | `test_wrongPolicyCannotFinalize` |
| Replay | live record cannot be resubmitted; settled id is `Closed`; revoked proof stops counting; spent notes invalidate funding | `test_replayedProofCannotFinalize`, `test_fundingRejectsSpentNotes` |

Statement reuse is allowed by design: one valid ProofCondition statement can gate several agreements (a credential
is not consumed). Single use is enforced where it matters, by note nullifiers (FundingCondition) and by each
settlement id closing once.

## 6. SDK

`@blackout/proofs`:
- `proofTypeId`, `publicSignalsHash`, `proofIdOf`, `proofConditionParams`: build condition params offchain.
- `checkProof(client, registry, typeId, publicInputs)`: returns `VALID | NOT_RECORDED | REVOKED | EXPIRED |
  TYPE_INACTIVE` before a finalize is sent, and cross-checks the answer against the registry's own `isValid`.
- `buildReceipt`, `verifyReceipt`: see RECEIPT_SPEC.md.
