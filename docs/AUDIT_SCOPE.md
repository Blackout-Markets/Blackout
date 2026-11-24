# Audit scope (request for proposal)

BLACKOUT is private bilateral settlement for tokenized stocks on Robinhood Chain: two parties agree terms off-chain
(encrypted RFQ), lock both legs in an escrow, and settle atomically when conditions hold; a shielded vault (Noir /
UltraHonk) lets a party fund without exposing balances. Nothing here has been externally audited. Mainnet deploy is
gated on this audit (docs/OPERATIONS.md, mainnet checklist).

Frozen commit: given in the bundle manifest (`script/audit-bundle.sh` writes it). Toolchain: solc 0.8.30, EVM cancun,
optimizer 10,000 runs, OpenZeppelin Contracts v5.7.0, forge-std v1.17.0, Noir 1.0.0, Barretenberg bb 6.0.0 (UltraHonk),
Poseidon2 from noir-lang/poseidon v0.4.0.

## In scope

Hand-written Solidity (code lines, comments and blanks excluded):

| contract | lines | role |
|---|---|---|
| src/BilateralEscrow.sol | 166 | holds both legs, atomic swap, refund after deadline; `fundFor` (EIP-712 `Fund(settlementId, party)` + optional EIP-2612 permit) lets a relayer pay gas |
| src/AgreementEngine.sol | 108 | condition-driven agreements (finalize to payee / refund to payer, both permissionless) |
| src/SettlementFactory.sol | 51 | allow-lists of modules, assets, conditions (owner = AdminGate) |
| src/SettlementRegistry.sol | 49 | settlement status machine + receipts |
| src/conditions/CompositeCondition.sol | 81 | AND / ANY / k-of-n over conditions |
| src/conditions/Conditions.sol | 49 | time / deadline / settlement / attestation / objection (optimistic window) conditions |
| src/conditions/PriceTriggerCondition.sol | 50 | Chainlink-style feed; latches a fresh round newer than creation that crosses the threshold |
| src/shielded/ShieldedVault.sol | 145 | note commitments, nullifiers, Merkle root, per-token deposit caps |
| src/proofs/ProofRegistry.sol | 116 | proof types to verifiers, verified proof records, revocation |
| src/proofs/FundingCondition.sol | 45 | settlement condition backed by a funding proof |
| src/proofs/PriceLimitCondition.sol | 47 | price-limit proof bound to an oracle round |
| src/proofs/{FundingVerifier,EligibilityVerifier,ProofCondition}.sol | 87 | adapters |
| src/governance/AdminGate.sol | 60 | guardian may only tighten instantly; everything else via timelock |
| src/agents/AgentAccount.sol | 224 | ERC-4337 account with scoped, capped session keys |
| src/libraries/ExactTransfer.sol | 13 | balance-delta checked transfers |
| src/interfaces/* | 36 | |
| **total** | **1,327** | |

Generated, check against their generators rather than line by line: `src/shielded/Poseidon2.sol` (981, from
`script/gen_poseidon2.py`), 5 UltraHonk verifiers (about 1,707 each).

Noir circuits (code lines): transact 90, price_limit 40, authorization 29, eligibility 25, funding 25, shared lib 62
(**271**). Priority: circuit soundness and the binding of public inputs to on-chain state (root, nullifiers, token,
amount, recipient, oracle round).

Generated UltraHonk verifiers (5 x 1,701 lines, `bb write_solidity_verifier -t evm`): verify that they are the
unmodified output for the shipped verification keys (the bundle carries the regeneration command and hashes); a full
line-by-line review of the generated code is optional.

Deploy and governance scripts: `script/Deploy*.s.sol`, `script/lib/Accounts.sol`, `script/preflight.sh`,
`script/rehearse-mainnet.sh`. Mis-deployment is a realistic failure mode; review the mainnet guards.

## Out of scope

Web app, REST API, SDK packages, private RFQ transport (separate review if wanted), the monitor, OpenZeppelin and
forge-std themselves, Robinhood Chain and its Stock Tokens, Chainlink-style feeds (trusted as documented).

## Questions we want answered

1. Can any party exit with both legs, or leave the other side unable to settle or refund? (escrow, registry status)
2. Can a shielded note be spent twice, minted without a deposit, or withdrawn to a recipient other than the one
   proved? Is the Merkle tree / nullifier logic sound under reorgs and concurrent transactions?
3. Are proof public inputs fully bound (no proof reuse across settlements, tokens, chains, or rounds)?
4. Can the guardian path in AdminGate loosen anything? Can the timelock be bypassed? Can ownership be stolen during the
   two-step handover?
5. AgentAccount: can a session key exceed its scope or caps, drain the EntryPoint deposit, or outlive revocation?
6. Fee-on-transfer / rebasing / pausable tokens: is the allow-list + ExactTransfer enough?
7. `fundFor`: can a signature be replayed (other settlement, other chain, other escrow, after a refund), front-run to
   grief the party, or used to pull funds from someone who did not sign? Is the permit try/catch safe?
8. PriceTriggerCondition: can a stale round, a round from before creation, a reverting / zero / negative feed, or a
   feed returning a manipulated `updatedAt` latch the condition? Can the latch be set for the wrong agreement params?
9. ObjectionCondition / AgreementEngine: can an objection be bypassed, made after the window, or used to lock funds
   past the deadline? Can anyone redirect a permissionless finalize / refund?

## Trust assumptions

- Owner of every contract is the AdminGate behind a TimelockController (mainnet delay 48 h) with a >= 2-of-3 Safe as
  proposer/guardian. Testnet uses a 1-of-1 Safe and a 1 day delay.
- Listed assets are Robinhood Stock Tokens (standard ERC-20 behaviour assumed, checked by ExactTransfer).
- No Chainlink-style feed for Stock Tokens exists on Robinhood Chain yet; testnet price runs used a test-only mock.
  PriceTriggerCondition trusts whichever feed the agreement names (the parties choose it).
- Keepers are untrusted: they only call permissionless finalize / refund, which pay the recorded payee / payer.
- The price feed is honest; a round older than `maxAge` or not newer than the last observation is rejected (PriceLimitCondition).
- Generated verifiers are correct for their keys (that is part of what is being audited).

## What we provide

- `script/audit-bundle.sh` output: source at the frozen commit, sha256 manifest, toolchain versions, test results.
- 150 forge tests (unit, invariants, real UltraHonk proofs), Slither run with 0 findings (it cannot build IR for OpenZeppelin EIP712 internals, so those functions are not analysed), the internal review
  (docs/SECURITY_REVIEW.md), specs (SHIELDED_STATE_SPEC, PROOF_CIRCUITS_SPEC, RECEIPT_SPEC, KEY_MANAGEMENT_SPEC,
  AGENT_POLICY_SPEC), live testnet deployment (chain 46630, addresses in contracts/deployments).
- Contact: blackouttt@proton.me
