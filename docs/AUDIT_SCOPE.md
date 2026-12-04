# Audit scope (request for proposal)

BLACKOUT is private bilateral settlement for tokenized stocks on Robinhood Chain: two parties agree terms off-chain
(encrypted RFQ), lock both legs in an escrow, and settle atomically when conditions hold; a shielded vault (Noir /
UltraHonk) lets a party fund without exposing balances. Nothing here has been externally audited (internal review
only, docs/SECURITY_REVIEW.md). Contracts are live on Robinhood Chain mainnet 4663 with source verified; see
"Deployed scope" below.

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
| src/proofs/{FundingVerifier,EligibilityVerifier,ProofCondition}.sol | 54 | adapters |
| src/proofs/{OwnershipVerifier,CredentialVerifier,SettlementDependencyVerifier}.sol | 45 | adapters for the three newer proof types (in code, not yet registered on mainnet) |
| src/governance/AdminGate.sol | 60 | guardian may only tighten instantly; everything else via timelock |
| src/agents/AgentAccount.sol | 224 | ERC-4337 account with scoped, capped session keys |
| src/libraries/ExactTransfer.sol | 13 | balance-delta checked transfers |
| src/interfaces/* | 36 | |
| **total** | **1,339** | |

Generated, check against their generators rather than line by line: `src/shielded/Poseidon2.sol` (981, from
`script/gen_poseidon2.py`), 7 UltraHonk verifiers (about 1,707 each).

Noir circuits (code lines, tests excluded): transact 80, price_limit 40, authorization 29, eligibility 25, funding 31,
ownership 19, credential 25, shared lib 50 (**299**). ownership and credential are newer and not yet registered on
mainnet. Priority: circuit soundness and the binding of public inputs to on-chain state (root, nullifiers, token,
amount, recipient, oracle round).

Generated UltraHonk verifiers (7 x ~1,701 lines, `bb write_solidity_verifier -t evm`): verify that they are the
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

## Deployed scope (Robinhood Chain mainnet 4663)

Scope commit: tag `scope-mainnet-v1` in https://github.com/Blackout-Markets/Blackout (the commit that adds this
section). Every address below has source verified on Sourcify (exact match, compiler settings above) and is shown as
verified on https://robinhoodchain.blockscout.com. Re-check any time with `RPC_URL=… contracts/script/verify-mainnet.sh`
(read-only). Addresses come from `contracts/deployments/*-4663.json`.

| contract | address |
|---|---|
| SettlementFactory | [`0xd7159C093cE32938207F53a855b0aAFC56556e07`](https://robinhoodchain.blockscout.com/address/0xd7159C093cE32938207F53a855b0aAFC56556e07?tab=contract) |
| SettlementRegistry | [`0x609416AE71Ce11e6602541398dACfddAced46b4f`](https://robinhoodchain.blockscout.com/address/0x609416AE71Ce11e6602541398dACfddAced46b4f?tab=contract) |
| BilateralEscrow | [`0xB40DbA7A21AbC76A0873569c24d594C5420e15a4`](https://robinhoodchain.blockscout.com/address/0xB40DbA7A21AbC76A0873569c24d594C5420e15a4?tab=contract) |
| AgreementEngine | [`0x4Eceb2360A23EA3cb7A81D53f69043b324cB788b`](https://robinhoodchain.blockscout.com/address/0x4Eceb2360A23EA3cb7A81D53f69043b324cB788b?tab=contract) |
| TimeCondition | [`0x8981C4756f7B7334e0169103060Bb54F1Bc7903E`](https://robinhoodchain.blockscout.com/address/0x8981C4756f7B7334e0169103060Bb54F1Bc7903E?tab=contract) |
| SettlementCondition | [`0xaa7DA431e7037112A06b99D01e827C1a5FdD47a2`](https://robinhoodchain.blockscout.com/address/0xaa7DA431e7037112A06b99D01e827C1a5FdD47a2?tab=contract) |
| AttestationCondition | [`0xebA5477B091125764E31A822028bfD048964a355`](https://robinhoodchain.blockscout.com/address/0xebA5477B091125764E31A822028bfD048964a355?tab=contract) |
| DeadlineCondition | [`0x46aEE69968D3aC2107d07c206467fB1126d93799`](https://robinhoodchain.blockscout.com/address/0x46aEE69968D3aC2107d07c206467fB1126d93799?tab=contract) |
| ObjectionCondition | [`0xC34739E5C3e72970985a70405AD6df0b3A3e0f22`](https://robinhoodchain.blockscout.com/address/0xC34739E5C3e72970985a70405AD6df0b3A3e0f22?tab=contract) |
| CompositeCondition | [`0x60A4E399149199e94BF3E27a5F5fa3358F475647`](https://robinhoodchain.blockscout.com/address/0x60A4E399149199e94BF3E27a5F5fa3358F475647?tab=contract) |
| PriceTriggerCondition | [`0xc0Dbf75681d2666301F06231E5329FC8334aAAE3`](https://robinhoodchain.blockscout.com/address/0xc0Dbf75681d2666301F06231E5329FC8334aAAE3?tab=contract) |
| ShieldedVault | [`0xCd42700d43DCEDFE4A8882EEE6d96C6fFEBC3750`](https://robinhoodchain.blockscout.com/address/0xCd42700d43DCEDFE4A8882EEE6d96C6fFEBC3750?tab=contract) |
| TransactVerifier (UltraHonk, shielded-transact.v1) | [`0x5595D1E5bEB2E450Dab2bAC6F8064e7D45CD515a`](https://robinhoodchain.blockscout.com/address/0x5595D1E5bEB2E450Dab2bAC6F8064e7D45CD515a?tab=contract) |
| ProofRegistry | [`0xC5fE186197661b175F60b366DF0cfBDda976fB65`](https://robinhoodchain.blockscout.com/address/0xC5fE186197661b175F60b366DF0cfBDda976fB65?tab=contract) |
| ProofCondition | [`0x9358F63Faf8202A881685602E218ca7820B19EAA`](https://robinhoodchain.blockscout.com/address/0x9358F63Faf8202A881685602E218ca7820B19EAA?tab=contract) |
| FundingVerifier (funding.v2) | [`0xFf2897C30b9192Ff5c1862B840785CcEeFCd6099`](https://robinhoodchain.blockscout.com/address/0xFf2897C30b9192Ff5c1862B840785CcEeFCd6099?tab=contract) |
| AuthorizationHonk (agent-authorization.v1) | [`0x19672146Cd8EF5d4bdB3393C167D83EB3bDFc359`](https://robinhoodchain.blockscout.com/address/0x19672146Cd8EF5d4bdB3393C167D83EB3bDFc359?tab=contract) |
| EligibilityVerifier (eligibility.v1) | [`0xF180a8bdf3452E12f6BA55D80a05Da8FF9a66623`](https://robinhoodchain.blockscout.com/address/0xF180a8bdf3452E12f6BA55D80a05Da8FF9a66623?tab=contract) |
| FundingCondition | [`0x2A5c423b75bc28D4018470535AC92590137a8dba`](https://robinhoodchain.blockscout.com/address/0x2A5c423b75bc28D4018470535AC92590137a8dba?tab=contract) |
| PriceLimitHonk (price-limit.v1) | [`0x4e78d75c26e2E81ef83357f62f73cc6C628e4e70`](https://robinhoodchain.blockscout.com/address/0x4e78d75c26e2E81ef83357f62f73cc6C628e4e70?tab=contract) |
| PriceLimitCondition | [`0x03639F33169F9747B10B465B96b86a148b6C402a`](https://robinhoodchain.blockscout.com/address/0x03639F33169F9747B10B465B96b86a148b6C402a?tab=contract) |
| FundingHonk (inner verifier) | [`0x20FBA535faa47Eef7d55247f19201E632510b4dC`](https://robinhoodchain.blockscout.com/address/0x20FBA535faa47Eef7d55247f19201E632510b4dC?tab=contract) |
| EligibilityHonk (inner verifier) | [`0x967BE34f91318c056eC93CA8d72BEe66f5BbD383`](https://robinhoodchain.blockscout.com/address/0x967BE34f91318c056eC93CA8d72BEe66f5BbD383?tab=contract) |
| RelationsLib (linked) | [`0x95106E74a137C0B23c35f91748F726DEb209c38f`](https://robinhoodchain.blockscout.com/address/0x95106E74a137C0B23c35f91748F726DEb209c38f?tab=contract) |
| ZKTranscriptLib (linked) | [`0xCEaf90b703Cd5f4beD52884d6c4Ca1666Bfae3a4`](https://robinhoodchain.blockscout.com/address/0xCEaf90b703Cd5f4beD52884d6c4Ca1666Bfae3a4?tab=contract) |
| TimelockController (48 h) | [`0x0d7CC42E14713b54a9B88F7B2C3D3a78304fA335`](https://robinhoodchain.blockscout.com/address/0x0d7CC42E14713b54a9B88F7B2C3D3a78304fA335?tab=contract) |
| AdminGate | [`0x59E7D4B0cCBE0FFB0D71626735A538a1314310B9`](https://robinhoodchain.blockscout.com/address/0x59E7D4B0cCBE0FFB0D71626735A538a1314310B9?tab=contract) |
| AgentAccount (proof run instance) | [`0x62987ab1667028f8c6333a1e8b199f7aeb00bbd1`](https://robinhoodchain.blockscout.com/address/0x62987ab1667028f8c6333a1e8b199f7aeb00bbd1?tab=contract) |

Owner of factory, vault and ProofRegistry: AdminGate. Guardian and timelock proposer: Safe 2-of-3
`0x249a6042c62CA1eaB6eceb894606Ad8E67F1Db8A`. Not in the deployed scope yet: OwnershipVerifier, CredentialVerifier,
SettlementDependencyVerifier (in code at the scope commit; deployment and registration need a 48 h timelock).
