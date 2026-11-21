# BLACKOUT internal security review

Status: IN PROGRESS. This is an internal review by the development team, NOT an independent audit. Do not describe
BLACKOUT as "audited" on the basis of this document.

| | |
|---|---|
| Base commit | `dc9718f` (round 1 fixes on top, see Findings) |
| Method | manual line review against the questions in `AUDIT_SCOPE.md`, regression test per fix, slither, full forge suite |
| Tooling | forge (81 tests), slither via `contracts/script/slither.sh` (0 results, 51 contracts, 59 detectors) |

## Coverage

| Component | Round 1 |
|---|---|
| `ShieldedVault.sol` | reviewed |
| `circuits/transact` (join-split, tree append) | reviewed |
| `BilateralEscrow.sol` | reviewed |
| `AgreementEngine.sol` (transfer paths) | reviewed |
| `proofs/ProofRegistry.sol`, `ProofCondition.sol` | reviewed |
| `conditions/Conditions.sol`, `CompositeCondition.sol` | reviewed |
| `agents/AgentAccount.sol` (EIP-7702 policy) | round 2 |
| `governance/AdminGate.sol`, factory/registry admin | round 2 |
| `circuits/{funding,price_limit,authorization,eligibility}`, `PriceLimitCondition` | round 2 |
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

### BO-04 Medium: shielded transactions can be front-run into failure (open, by design)

The vault passes `currentRoot()` as the proof's `pre_root` and `nextIndex / 2` as the insert position, so every proof
is bound to one exact tree state. Any transaction mined first invalidates all pending proofs, which must be rebuilt.
A cheap zero-value transfer is enough to do this (see BO-02), so an attacker can keep other users' transactions
failing for as long as they keep paying gas. Funds are not at risk; the flow is delayed.

Mitigation today: none automatic. The SDK wallet can resync the tree from `NewCommitment` events and the user
proves again; an automatic resync-and-retry in `@blackout/shielded` is a planned client fix. A structural fix (the contract computes the
append, or an on-chain queue) changes the circuit and the vault and is out of scope for round 1.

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

## Remaining work

1. Round 2: AgentAccount (7702 session policy), AdminGate / factory admin, the four proof circuits and
   PriceLimitCondition.
2. Negative tests per circuit constraint (each `assert` removed must make a test fail).
3. Deeper fuzz / invariant runs, and mutation testing of the fund-holding contracts.
4. Redeploy the testnet contracts that changed (ShieldedVault, BilateralEscrow, ProofRegistry) before release.
