# Security review (M6a, internal)

This is an internal pass, not an audit. Mainnet needs an external audit of everything under `contracts/src`
(generated verifiers included) and of the Noir circuits.

## Tooling and how to rerun

| check | command | result (2026-11-19) |
|---|---|---|
| forge tests (incl. real UltraHonk proofs) | `pnpm contracts:test` | 67 passed |
| Slither 0.11, High/Medium/Low detectors | `pnpm contracts:slither` | 0 open findings (50 contracts, 59 detectors) |
| dependency advisories (prod) | `pnpm audit` | 0 open, 4 triaged (below) |
| secrets in git history | `gitleaks detect` | no leaks (all commits) |

`contracts/script/slither.sh` swaps the generated UltraHonk verifiers for their `IVerifier` interface because Slither
crashes on them (constant folding). They are covered by the real-proof forge tests instead.

## Fixed in this pass

1. AgentAccount, ERC-4337 path: a session-signed UserOp was accepted at validation as soon as the signature and session
   existed; scope and caps were only enforced at execution. A reverted op still pays gas from the account's
   EntryPoint deposit, so a leaked session key could burn the deposit with ops that always revert.
   `validateUserOp` now also checks, using only the account's own storage (ERC-7562 safe): value is 0, the
   (target, selector) pair is granted, and for token moves the recipient is granted, per-call and daily caps hold.
   Tests: `test_erc4337Validation` (5 rejected shapes + truncated calldata), `test_erc4337RejectsOverDaily`.
   Execution-time checks stay; validation is a pre-filter, not the authority.
2. Explicit zero init of two accumulators (`CompositeCondition.hits`, `ShieldedVault.publicAsset`). No behaviour change.
3. `ws` 8.18 (two advisories, pulled by a wallet connector) pinned to ^8.21 via `pnpm.overrides`.

## Triaged Slither findings (annotated in source)

| detector | where | why it is acceptable |
|---|---|---|
| arbitrary-send-eth | AgentAccount `_call` | only owner/EntryPoint-owner paths can send value; session paths force value 0 |
| incorrect-equality | AgentAccount `sp.day == _today()` | compares a day bucket id, not a balance |
| unused-return | AgentAccount `ECDSA.tryRecover` | the error is checked; the third value is only the bad-s detail |
| reentrancy-no-eth | BilateralEscrow `createAndFund` | `create` only calls our immutable factory and registry |
| unused-return | PriceLimitCondition `getRoundData` | only answer and updatedAt are used; the round id is bound to the proof |

## Triaged dependency advisories (`pnpm.auditConfig.ignoreGhsas`)

| advisory | package | path | why |
|---|---|---|---|
| GHSA-mrhx-c7xc-m3w5 | zod 3.x | wallet SDK internals (MetaMask/WalletConnect) | our code uses zod 4.6.7; the old copies only parse wallet-provider messages in the browser |
| GHSA-w5hq-g745-h8pq | uuid 8/9 | wallet SDK internals | we never pass caller buffers to uuid |
| GHSA-vcc3-ghjq-m6fr, GHSA-qr28-fpjm-wq7f | decode-uri-component 0.2.2 | WalletConnect query-string | browser-only, decodes the wallet's own URIs |

Revisit when wagmi connectors bump these; the ignore list must shrink, never grow silently.

## Known limits and trust assumptions (carry into the audit scope)

- Owner keys: AgentAccount owner, ProofRegistry admin, ShieldedVault owner are single EOAs on testnet. Mainnet: multisig
  plus timelock for anything that changes verifiers or caps.
- Generated verifiers (UltraHonk) and Noir circuits are trusted as generated; circuit soundness is out of scope here.
- REST v1 state (webhooks, rate limits, idempotency) is in memory; horizontal scaling needs a shared store.
- Session caps assume USDG = 1 USD.
- The ERC-4337 path is unit-tested against a pranked EntryPoint, not yet through a live bundler.
