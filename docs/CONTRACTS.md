# Contracts

Foundry project in `contracts/` (solc 0.8.30, EVM cancun, OpenZeppelin v5.7.0). No upgradeable proxies.
Line counts and roles per file are in [AUDIT_SCOPE.md](AUDIT_SCOPE.md).

## Modules

| Contract | Role |
| --- | --- |
| `SettlementFactory` | Allow-lists of settlement modules, assets and conditions; creates settlement ids |
| `SettlementRegistry` | Canonical status machine for every settlement, receipts |
| `BilateralEscrow` | Holds both legs of a deal and swaps them atomically on the second `fund`; `fundFor` for gasless deposits; `cancel` / `refund` |
| `AgreementEngine` | Conditional payments: `create`, `finalize` (to payee, when every condition holds), `refund` (to payer, after the deadline). Both finalize and refund are permissionless |
| `Conditions.sol` | `TimeCondition`, `DeadlineCondition`, `SettlementCondition`, `AttestationCondition`, `ObjectionCondition` |
| `CompositeCondition` | AND / OR / THRESHOLD over conditions (max 8 per group, 4 levels) |
| `PriceTriggerCondition` | Chainlink-style feed crossing, latched with `trigger` |
| `ShieldedVault` | Multi-asset shielded pool: public ERC-20 in, private notes inside; one `transact` for deposit, private transfer and withdrawal |
| `ProofRegistry` | Binds proof types to verifiers; a proof is verified once and stored as a record |
| `ProofCondition`, `FundingCondition`, `PriceLimitCondition` | Conditions backed by proofs in the registry |
| `HonkVerifier` + `*Verifier` | Generated UltraHonk verifiers for the Noir circuits (do not edit) |
| `AgentAccount` | ERC-4337 account with scoped, capped session keys for agents |
| `AdminGate` | Single owner of factory, vault and registry; guardian may only tighten, everything else via the timelock |

## Settlement lifecycle

`Status` in `src/interfaces/ISettlementRegistry.sol`. Allowed transitions are enforced in `SettlementRegistry`.

```
Created ─────────────► Funded ──► Settled
   │                      ▲  │
   └──► PartiallyFunded ──┘  └──► Expired ──► Refunded

Created         ──► Expired | Cancelled | Invalidated
PartiallyFunded ──► Expired | Cancelled
Terminal: Settled, Refunded, Cancelled, Invalidated
```

| Status | Meaning |
| --- | --- |
| Created | Terms recorded, nothing funded |
| PartiallyFunded | One leg in escrow |
| Funded | Both legs in escrow, conditions evaluated |
| Settled | Legs delivered, receipt emitted |
| Expired | Deadline passed before settlement |
| Refunded | Deposits returned after expiry |
| Cancelled / Invalidated | Closed before settlement |

## Agreement templates

Served by `GET /api/v1/agreements/templates` and built from the condition modules above:
`arbiter_escrow`, `delivery_vs_payment`, `milestone`, `panel`, `payer_or_arbiter`, `after_deal`, `time_lock`,
`performance_bond`, `optimistic`, `price_trigger`. Vesting schedules are built as a series of `time_lock`
agreements (`POST /agreements/vesting`). `termsHash` equals `AgreementEngine.hashAgreement`.

## Proof types

`packages/proofs/src/types.ts` (`PROOF_TYPE_LABELS`), id = `keccak256(label)`:

| Type | Label | Verifier |
| --- | --- | --- |
| SHIELDED_TRANSACT | `blackout.proof.shielded-transact.v1` | `HonkVerifier` (vault) |
| FUNDING | `blackout.proof.funding.v2` | `FundingVerifier` + `FundingCondition` |
| ELIGIBILITY | `blackout.proof.eligibility.v1` | `EligibilityVerifier` |
| AGENT_AUTHORIZATION | `blackout.proof.agent-authorization.v1` | `AuthorizationVerifier` |
| PRICE_LIMIT | `blackout.proof.price-limit.v1` | `PriceLimitVerifier` + `PriceLimitCondition` |
| OWNERSHIP | `blackout.proof.ownership.v1` | next circuit |
| CREDENTIAL | `blackout.proof.credential.v1` | next circuit |
| SETTLEMENT_DEPENDENCY | `blackout.proof.settlement-dependency.v1` | next circuit |

Circuit details: [PROOF_CIRCUITS_SPEC.md](PROOF_CIRCUITS_SPEC.md), [SHIELDED_STATE_SPEC.md](SHIELDED_STATE_SPEC.md).

## Agent sessions

`AgentAccount.grantSession(agent, validAfter, validUntil, policyHash, calls, limits)` scopes a session key to
target + selector pairs and per-token `perCall` / `daily` limits. `executeAsSession` reverts with
`OverPerCall` / `OverDaily` past a limit; `remainingToday` and `isCallAllowed` are views; `revokeSession(agent)`
ends the session at once. The owner-side policy and how it maps to a grant: [AGENT_POLICY_SPEC.md](AGENT_POLICY_SPEC.md).

## Governance

Safe 2-of-3 (`0x249a6042c62CA1eaB6eceb894606Ad8E67F1Db8A`) → `TimelockController` (172800 s, no admin) → `AdminGate`.
The guardian can instantly `delistModule`, `delistAsset`, `delistCondition`, `lowerDepositCap` and
`disableProofType`. Everything else (listing, raising caps, ownership) waits the full delay. Vault deposit cap on
mainnet: 10 tokens per asset (TSLA, AMZN, NVDA). The deployer key holds no role. See [OPERATIONS.md](OPERATIONS.md).

## Mainnet deployment (chain id 4663)

Explorer: [robinhoodchain.blockscout.com](https://robinhoodchain.blockscout.com).

### Settlement (`contracts/deployments/chain-4663.json`)

| Contract | Address |
| --- | --- |
| AgreementEngine | [`0x4Eceb2360A23EA3cb7A81D53f69043b324cB788b`](https://robinhoodchain.blockscout.com/address/0x4Eceb2360A23EA3cb7A81D53f69043b324cB788b) |
| AttestationCondition | [`0xebA5477B091125764E31A822028bfD048964a355`](https://robinhoodchain.blockscout.com/address/0xebA5477B091125764E31A822028bfD048964a355) |
| BilateralEscrow | [`0xB40DbA7A21AbC76A0873569c24d594C5420e15a4`](https://robinhoodchain.blockscout.com/address/0xB40DbA7A21AbC76A0873569c24d594C5420e15a4) |
| CompositeCondition | [`0x60A4E399149199e94BF3E27a5F5fa3358F475647`](https://robinhoodchain.blockscout.com/address/0x60A4E399149199e94BF3E27a5F5fa3358F475647) |
| DeadlineCondition | [`0x46aEE69968D3aC2107d07c206467fB1126d93799`](https://robinhoodchain.blockscout.com/address/0x46aEE69968D3aC2107d07c206467fB1126d93799) |
| ObjectionCondition | [`0xC34739E5C3e72970985a70405AD6df0b3A3e0f22`](https://robinhoodchain.blockscout.com/address/0xC34739E5C3e72970985a70405AD6df0b3A3e0f22) |
| PriceTriggerCondition | [`0xc0Dbf75681d2666301F06231E5329FC8334aAAE3`](https://robinhoodchain.blockscout.com/address/0xc0Dbf75681d2666301F06231E5329FC8334aAAE3) |
| SettlementCondition | [`0xaa7DA431e7037112A06b99D01e827C1a5FdD47a2`](https://robinhoodchain.blockscout.com/address/0xaa7DA431e7037112A06b99D01e827C1a5FdD47a2) |
| SettlementFactory | [`0xd7159C093cE32938207F53a855b0aAFC56556e07`](https://robinhoodchain.blockscout.com/address/0xd7159C093cE32938207F53a855b0aAFC56556e07) |
| SettlementRegistry | [`0x609416AE71Ce11e6602541398dACfddAced46b4f`](https://robinhoodchain.blockscout.com/address/0x609416AE71Ce11e6602541398dACfddAced46b4f) |
| TimeCondition | [`0x8981C4756f7B7334e0169103060Bb54F1Bc7903E`](https://robinhoodchain.blockscout.com/address/0x8981C4756f7B7334e0169103060Bb54F1Bc7903E) |

### Shielded and proofs (`contracts/deployments/shielded-chain-4663.json`)

| Contract | Address |
| --- | --- |
| AuthorizationVerifier | [`0x19672146Cd8EF5d4bdB3393C167D83EB3bDFc359`](https://robinhoodchain.blockscout.com/address/0x19672146Cd8EF5d4bdB3393C167D83EB3bDFc359) |
| EligibilityVerifier | [`0xF180a8bdf3452E12f6BA55D80a05Da8FF9a66623`](https://robinhoodchain.blockscout.com/address/0xF180a8bdf3452E12f6BA55D80a05Da8FF9a66623) |
| FundingCondition | [`0x2A5c423b75bc28D4018470535AC92590137a8dba`](https://robinhoodchain.blockscout.com/address/0x2A5c423b75bc28D4018470535AC92590137a8dba) |
| FundingVerifier | [`0xFf2897C30b9192Ff5c1862B840785CcEeFCd6099`](https://robinhoodchain.blockscout.com/address/0xFf2897C30b9192Ff5c1862B840785CcEeFCd6099) |
| HonkVerifier | [`0x5595D1E5bEB2E450Dab2bAC6F8064e7D45CD515a`](https://robinhoodchain.blockscout.com/address/0x5595D1E5bEB2E450Dab2bAC6F8064e7D45CD515a) |
| PriceLimitCondition | [`0x03639F33169F9747B10B465B96b86a148b6C402a`](https://robinhoodchain.blockscout.com/address/0x03639F33169F9747B10B465B96b86a148b6C402a) |
| PriceLimitVerifier | [`0x4e78d75c26e2E81ef83357f62f73cc6C628e4e70`](https://robinhoodchain.blockscout.com/address/0x4e78d75c26e2E81ef83357f62f73cc6C628e4e70) |
| ProofCondition | [`0x9358F63Faf8202A881685602E218ca7820B19EAA`](https://robinhoodchain.blockscout.com/address/0x9358F63Faf8202A881685602E218ca7820B19EAA) |
| ProofRegistry | [`0xC5fE186197661b175F60b366DF0cfBDda976fB65`](https://robinhoodchain.blockscout.com/address/0xC5fE186197661b175F60b366DF0cfBDda976fB65) |
| ShieldedVault | [`0xCd42700d43DCEDFE4A8882EEE6d96C6fFEBC3750`](https://robinhoodchain.blockscout.com/address/0xCd42700d43DCEDFE4A8882EEE6d96C6fFEBC3750) |

### Governance (`contracts/deployments/governance-chain-4663.json`)

| Contract | Address |
| --- | --- |
| AdminGate | [`0x59E7D4B0cCBE0FFB0D71626735A538a1314310B9`](https://robinhoodchain.blockscout.com/address/0x59E7D4B0cCBE0FFB0D71626735A538a1314310B9) |
| TimelockController | [`0x0d7CC42E14713b54a9B88F7B2C3D3a78304fA335`](https://robinhoodchain.blockscout.com/address/0x0d7CC42E14713b54a9B88F7B2C3D3a78304fA335) |

## Verification

```bash
RPC_URL=<rpc> ./contracts/script/preflight.sh --mainnet   # bytecode, wiring, owners, caps against the JSON
```
