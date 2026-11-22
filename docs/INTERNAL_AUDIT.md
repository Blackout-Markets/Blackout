# BLACKOUT internal security review

Status: ROUND 2 COMPLETE (internally reviewed, unaudited). This is an internal review by the development team, NOT an independent audit. Do not describe
BLACKOUT as "audited" on the basis of this document.

| | |
|---|---|
| Base commit | `dc9718f`; round 1 `f10c7d1`, round 2 `745b07f`, BO-06 `863d156`, BO-04 `87068fa`, tests `fa247e5` `3665f9c` |
| Method | manual line review against `AUDIT_SCOPE.md`, regression test per fix (stash-checked against the old code), negative witness test per circuit constraint, invariant fuzzing, hand mutants, slither |
| Tooling | forge (85 tests incl. 3 invariant suites, 256 runs x 64 depth), vitest (circuits 34, shielded 31), slither via `contracts/script/slither.sh` (0 results, 53 contracts, 59 detectors) |

## Coverage

| Component | Round 1 |
|---|---|
| `ShieldedVault.sol` | reviewed |
| `circuits/transact` (join-split, tree append) | reviewed |
| `BilateralEscrow.sol` | reviewed |
| `AgreementEngine.sol` (transfer paths) | reviewed |
| `proofs/ProofRegistry.sol`, `ProofCondition.sol` | reviewed |
| `conditions/Conditions.sol`, `CompositeCondition.sol` | reviewed |
| `agents/AgentAccount.sol` (session policy) | reviewed (round 2) |
| `governance/AdminGate.sol`, factory/registry admin | reviewed (round 2) |
| `circuits/{lib,funding,price_limit,authorization,eligibility}`, `FundingCondition`, `PriceLimitCondition` | reviewed (round 2) |
| Generated verifiers | not reviewed by hand; regenerated and diffed by `audit-bundle.sh` |

## Findings

Severity: High = loss or permanent lock of funds; Medium = funds delayed or a flow blocked by a third party;
Low / Info = hardening, documentation.

### BO-01 Medium: proof records could be squatted (fixed)

`ProofRegistry.submit` stored the first record for a statement and refused any later one (`AlreadyRecorded`). A proof
is public once it is in the mempool, so a front-runner could submit it first, then `revoke` it or set a 1-second
expiry. The statement could then never be recorded again and every `ProofCondition` agreement committed to it could
not finalize (payer funds only came back through `refund` after the deadline).

Fix: a record that is no longer valid (revoked, expired) can be replaced by a new submission. A live record stays final.
Test: `ProofRegistry.t.sol::test_squattedRecordCanBeReplaced` (fails on the old code with `AlreadyRecorded`).

### BO-02 High: tree exhaustion could lock the shielded pool (fixed)

Every `transact` appends two leaves to a depth-20 tree (2^20 leaves). A private transfer whose two inputs are
zero-value padding notes needs no tokens and no tree membership, so anyone can append leaves for the cost of gas.
Once `nextIndex` reached 2^20 every call reverted with `TreeFull`, withdrawals included, which would lock all
deposits permanently.

Fix: `WITHDRAW_RESERVE = 2^16` leaves are kept for withdrawals; deposits and private transfers stop at
2^20 - 2^16. Test: `ShieldedVault.t.sol::test_withdrawReserveKeepsExitsOpen`.

Residual risk: an attacker can still fill the non-reserved part (about 491k transactions of gas), which ends deposits
and transfers in that vault. The reserve can only be consumed by withdrawals that move real value out, so it holds
roughly 32k exits. Recovery at that point is a new vault deployment. The vault is behind per-token deposit caps,
which bound the value at stake.

### BO-03 Medium: a frozen party could lock the counterparty's deposit (fixed)

`BilateralEscrow.cancel` / `refund` pushed both deposits back in one transaction. Compliance-controlled tokens
(stock tokens, stablecoins) can block an account from receiving. If one party was frozen, the exit reverted and the
other party's deposit was stuck as well, with no way out.

Fix: each return uses `trySafeTransfer`; a failed leg becomes a claimable balance (`owed`, `claim(token, to)`,
events `Owed` / `Claimed`). The party can claim to another address. Tests:
`Settlement.t.sol::test_frozenPartyDoesNotLockCounterparty`, `test_frozenSideDoesNotBlockBuyerRefund`.

`AgreementEngine` moves one party's funds per call (`finalize` to payee, `refund` to payer), so a freeze only affects
the frozen party itself. No change.

### BO-04 Medium: shielded transactions could be front-run into failure (fixed)

The vault passed `currentRoot()` as the proof's `pre_root` and `nextIndex / 2` as the insert position, so every proof
was bound to one exact tree state. Any transaction mined first invalidated all pending proofs, and a cheap zero-value
transfer was enough to keep other users' transactions failing. Funds were not at risk; the flow was delayed.

First mitigation (client, `87068fa`): `transactWithResync` re-synced, re-proved and resent.

Structural fix: the circuit no longer takes `pre_root`, `post_root`, `insert_pair_index` or `insert_path`; a proof
depends on the tree only through its membership `root`, which the vault accepts from its last 64 roots. The vault
appends both output commitments itself with an incremental Merkle tree (`filledSubtrees`) over Poseidon2
(`contracts/src/shielded/Poseidon2.sol`, generated by `contracts/script/gen_poseidon2.py` from the Barretenberg
parameters). Tests:
- `Poseidon2.t.sol`: hash vectors match bb.js; the empty-subtree chain ends at `EMPTY_ROOT`.
- `ShieldedVault.t.sol` `test_onChainAppendMatchesSdkRoots`: the on-chain root equals the SDK tree root after every tx.
- `ShieldedVault.t.sol` `test_proofSurvivesTreeMovingFirst`: a withdrawal proved before another tx landed still settles.
- `resync.test.ts`: the client retries only `UnknownRoot` (root left the 64-root window) and no longer re-proves when
  the tree merely moved.

Cost: the circuit drops from 15,551 to 9,824 gates; the vault pays 20 Poseidon2 hashes per transact (about 19.4k gas
each). Residual: a proof still goes stale after 64+ transactions land while it is pending. Redeployed on 46630 as
ShieldedVault `0x3C748fF0d5680e7C5E4C1774F866A26DCfb291cf` (owner AdminGate); live deposit / transfer / double-spend
rejection / withdraw ran end to end at about 4.1-4.5M gas per transact (was about 3.6M). The previous vault
`0x889c…CCa3` is retired and keeps 1.5 test TSLA from earlier demos.

### BO-06 High: funding proofs accepted notes that were already spent (fixed)

`circuits/funding` proved "I control notes in the tree with root R totalling >= threshold". Spent notes are never
removed from the tree; spending only records a nullifier. So a user could deposit once, withdraw everything, and keep
proving the old balance against every later root, and the same notes could back any number of proofs at once. A
`FundingCondition` said "this party once held X", not "holds X".

Fix (proof type bumped to `blackout.proof.funding.v2`): the circuit publishes each counted note's vault nullifier
`H(DOM_NULLIFIER, secret, commitment, index)`, 0 for a zero-value padding slot (so nobody can grief padding by
spending a matching dummy note). `FundingVerifier` rejects a proof whose non-zero nullifier is spent
(`NoteSpent`), and `FundingCondition` stores the nullifiers at `bind` and goes false the moment one is spent.
Tests: `funding` nargo tests (padding gives 0, wrong nullifier fails), `ProofCircuits.t.sol::test_fundingRejectsSpentNotes`
(on the old contracts the 6-input proof cannot even be recorded) and `test_fundingNullifierCannotBeSwapped` (zeroing a
nullifier breaks the proof). Trade-off: revealing the nullifiers links a funding proof to the later spend of the same
notes. The web app does not produce funding proofs today, so no UI change was needed.

### BO-07 Medium: an expired credential kept satisfying eligibility conditions (fixed)

`circuits/eligibility` proves `expiry >= valid_until`, but nothing onchain compared `valid_until` to the clock, and the
record's expiry was whatever the submitter chose (0 = never). A proof of a credential that lapsed stayed valid forever.

Fix: verifiers may implement `IExpiringVerifier.expiryOf(publicInputs)`; `ProofRegistry.submit` caps the record expiry
at that value and rejects a statement that has already lapsed. `EligibilityVerifier` wraps the generated verifier and
returns `valid_until`; `DeployShielded` registers the wrapper. Test:
`ProofCircuits.t.sol::test_eligibilityRecordExpiresWithCredential` (fails on the old registry: expiry 0).

### BO-08 Low: agent authorization limits are per action, not cumulative (open, documented)

`circuits/authorization` checks `amount <= max_amount` and `deadline <= expiry` for one action. The policy has no
nonce or running total, so one signed policy authorizes any number of actions of up to `max_amount` each until
`expiry`. `deadline` is private, so the chain cannot enforce it either; the consumer of `action_hash` must. Onchain
spending by agents is separately capped by `AgentAccount` (per call and per day), which is the binding limit.

### BO-09 Low: AgentAccount policy edges (open, documented)

- Caps apply to `approve`, `transfer`, `transferFrom` and `increaseAllowance` on any target. If an owner grants a token
  selector outside that set that moves value (ERC-1363 `transferAndCall` / `approveAndCall`, `permit`-style calls),
  the move is not capped. The owner chooses the grants; the SDK should refuse to emit such grants.
- The daily bucket is the UTC day (`block.timestamp / 1 days`), so up to twice `daily` can move around midnight.
- A session can call any granted non-token selector on a granted target; caps then hold only through allowances. This
  is the intended model (spend flows through capped approvals) and holds for BilateralEscrow and AgreementEngine,
  which pull with `transferFrom`.

### BO-10 Info: governance and registry checked

- AdminGate: guardian powers only tighten (delist, lower cap, disable type); everything else goes through the
  timelock. `accept` can only accept ownership already offered to the gate.
- Delisting a condition blocks new agreements and makes a `CompositeCondition` using it unmet; funds remain
  recoverable through `refund` after the deadline. Delisting an asset or module does not affect exits.
- Settlement ids include chain id, factory, module, creator and a per-creator nonce; the status machine has no path
  out of a terminal state.
- `PriceLimitCondition` binds only a price equal to the feed's answer for a fresh round and only moves forward in time.

### BO-05 Info: checked and not an issue

- Membership index aliasing: `root_from` uses `index.to_le_bits::<N>()`, which constrains the index to N bits, so one
  leaf cannot yield two nullifiers by `index + 2^20`.
- Value overflow in the join-split: amounts are bounded to 128 bits and `extAmount` to (-2^127, 2^127), so the field
  sum cannot wrap.
- Withdrawal recipient and amount are bound through `ext_data_hash` (chain id and vault address included), so a
  copied proof cannot redirect funds or replay on another chain or vault.
- A copied deposit pulls tokens from the copier, not from the original depositor.
- Escrow `create` requires the caller to be a party; funding pulls exact amounts (fee-on-transfer rejected);
  state is written before transfers and every external entry point is `nonReentrant`.
- `CompositeCondition` validates the whole tree against the factory allowlist before evaluating any leaf.

### Circuit constraint coverage

Every assert in `transact`, `funding`, `authorization` and `eligibility` has a negative witness test that breaks only
that relation and expects the circuit to refuse, with the assert message where it has one:
`packages/shielded/test/constraints.test.ts` (transact, 10 constraints) and `packages/circuits/test/constraints.test.ts`
(funding 6, authorization 5, eligibility 6). `price_limit` is covered by its nargo tests. Spot mutation check: deleting
the funding "duplicate note" assert makes exactly that test fail.

### Vault and escrow invariants

`contracts/test/VaultInvariants.t.sol` fuzzes random deposit / withdraw / private-transfer / replay / expired-root
sequences against `ShieldedVault` with an accept-all verifier (bookkeeping only; value conservation stays with the
circuit). Invariants: tokens held == net deposits, one leaf pair and two fresh nullifiers per accepted tx, the root
advances to the submitted post-root, spent nullifiers and roots older than the 64-root window are never accepted.
Mutants killed: nullifier not marked, withdraw transfer skipped, root not stored. The escrow solvency invariant now
counts pull-payment `owed` balances (BO-03).

### Automated mutation testing and symbolic checks

Gambit 0.2.1 generated 205 mutants of `ShieldedVault.sol`. Each one ran against the vault, invariant, proof-registry
and funding suites (`contracts/script/mutation.sh`). First pass: 176 killed, 1 killed by timeout (loop increment
deleted), 17 survived and 11 not yet run. The survivors were guard paths the real-proof suite never reached: verifier
returning `false`, duplicate nullifier, `extAmount` bounds, missing token on a public leg, zero-token cap, zero root,
`WITHDRAW_RESERVE` value, the deposit limit before the reserve, root-history wraparound and `NewCommitment` indices.
`test/VaultGuards.t.sol` (switchable verifier) now covers each of them. On the second pass all 17 former survivors and
the 11 remaining mutants were killed: **205/205 killed**. None of the survivors was a bug in the code; they were gaps
in the tests.

`test/MerkleAppend.t.sol` compares the on-chain incremental append (BO-04) against a full tree recomputation for 1..12
pairs of random leaves (fuzz, 1024 runs). Halmos 0.3 proves, over all inputs (`bash script/halmos.sh`):
- `check_fieldAmountRoundTrip`: for every |extAmount| < 2^248, the field encoding is in range and decodes back to
  the same signed amount.
- `check_eval1..4` (`CompositeSymbolic.t.sol`): for every op, every k, and every truth assignment of 1 to 4 leaves,
  the short-circuit `isMet` returns the same answer as plain AND/OR/k-of-n counting, `explain` agrees and reports
  exactly the true leaves, and every malformed node reverts.
- `check_stateMachine` (`RegistrySymbolic.t.sol`): over every 4-step sequence of requested transitions, terminal
  states never move, status never rewinds to None/Created, Settled is reached only from Funded, Refunded only from
  Expired, Funded only from Created/PartiallyFunded and Invalidated only from Created, rejected transitions change
  nothing, and `isFinal` is true exactly when the status is Settled.
- `check_onlyModuleMoves`: no address other than the module of record can change the status.
- `check_conservation` (`EscrowSymbolic.t.sol`): for any amounts and any 3-step sequence of fund (buyer or seller),
  cancel and refund, value is conserved per token, the escrow holds exactly the open deal's deposits, and a closed
  deal ends either fully swapped or with every deposit back with its owner.
- `check_nullifierSingleUse` (`VaultSymbolic.t.sol`, verifier stubbed to accept-all): a nullifier is accepted at most
  once, within one tx and across txs. `check_depositCap`: deposits above the per-asset cap, or into a closed asset,
  move nothing; accepted deposits and withdrawals move exactly their amount; withdrawals never exceed the balance.
  The stub means these hold for any proof the verifier accepts. Circuit soundness is a separate assumption.
As sanity checks, hand mutants are caught: Expired allowed to move to Settled (15 counterexamples), refund dropping
the seller's deposit, the cap check off by one, and one nullifier left unmarked. CI runs `script/halmos.sh` (job
`halmos`, pinned halmos 0.3.3) and every property also as a 1024-run forge fuzz test. Gambit cannot parse
the generated assembly in `Poseidon2.sol`, so its mutants are 0. That library is locked instead by the bb.js vectors,
EMPTY_ROOT and the SDK root parity tests.

The same runner (`script/mutation.sh <file> <suites>`) was then pointed at the settlement layer. `BilateralEscrow.sol`:
81 mutants, 79 killed, 2 survived (stranger calling `fund`, `cancel` after the deadline); both are now tested in
`Settlement.t.sol`. `SettlementRegistry.sol`: 20 mutants, 18 killed, 2 survived (the transition check removed, and
`Expired` handling widened); `test/SettlementRegistry.t.sol` now checks all 81 (from, to) state pairs. All four
former survivors were re-run against the new tests and killed. Totals: **306/306 killed** across the three contracts.

`AgentAccount.sol` (session-key 4337 account): 175 mutants, 141 killed, 34 survived. The survivors were the
grant-window check, epoch bumps on regrant/revoke (a regranted or revoked session could otherwise revive old call
grants), the session-signature prefix and signer checks, the `executeAsSession`-only callData check, calldata bounds
in `_innerData`, the non-token and `transferFrom` paths, `TokenNotGranted`, the daily bucket update and `_today()`
arithmetic, and `CallFailed` bubbling. Eight new tests in `AgentAccount.t.sol` kill 31 of them. The remaining 3 are
equivalent mutants: the `granted` early return in `remainingToday` (an ungranted slot is all zeros anyway), the
`cd.length < 164` and `!ok` guards in `_sessionOpAllowed` (they are covered by later checks that also return
false), and the `data.length < 4` guard in `_tokenMoveOf` (selector 0 is never a token move).
`SettlementFactory.sol`: 28 mutants, 24 killed, 4 survived (three zero-address checks and `setAsset(..., false)`),
all killed by `test_factoryAdminGuards`. Running total: **509 mutants, 506 killed, 3 equivalent, 0 live survivors**.

Second batch, the engine, governance and condition contracts: 257 compilable mutants (AgreementEngine 46,
AdminGate 18 plus 1 uncompilable, ProofRegistry 41, CompositeCondition 94, PriceLimitCondition 32,
FundingCondition 11, Conditions 5, ProofCondition 1, ExactTransfer 9). 33 survived at first. New tests kill 21 of
them: double finalize/refund, terms mismatch and premature refund, AdminGate zero-address constructor and the
guardian condition delist, verifier expiry caps, re-enabling a proof type, k-of-n scans that must continue past
misses, eager validation of nested nodes and `explain`, and price-observation age for very old rounds (catches `-`
replaced by `%`). The other 12 are equivalent. In CompositeCondition there are 10: six touch only the early-false
shortcut in `_eval`, which is an optimisation and leaves the result unchanged, and four touch the self-call or
depth argument in `_child`, which is fine because `_validate` already enforced depth. In the price-limit and funding
`bind` there are 2: the public-input length guard, which is already pinned because the proof id is a hash of the
exact input array that the verifier accepted.
Running total: **766 mutants, 751 killed, 15 equivalent, 0 live survivors**.

## Testnet deployment of the reviewed code

Chain 46630, commit `839383e`, all owned contracts held by AdminGate `0x8EB93b38B5eFB2eBDa9644580C8682bE00f67c9E`
(timelock 86400 s), `contracts/script/preflight.sh` passed. Addresses: `contracts/deployments/chain-46630.json` and
`contracts/deployments/shielded-chain-46630.json` (ShieldedVault `0x3C748fF0d5680e7C5E4C1774F866A26DCfb291cf`,
BilateralEscrow `0x693cF64F1215625e24d4a916b2C73a0C7d3599AB`, ProofRegistry `0xAff2139C8BE891025189bC560fc7F40A4CeF43Dc`).
The earlier deployment is superseded and no longer referenced.

## Remaining work

2. Gambit now covers every hand-written contract (only the generated Honk verifiers and Poseidon2 are excluded);
   rerun it on every contract change.
3. BO-08 / BO-09 are accepted and documented; revisit before raising mainnet caps.
4. An independent external audit before mainnet caps are raised beyond the guarded-launch limits.
