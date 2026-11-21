# Security review (M6a, internal)

This is an internal pass, not an audit. Mainnet needs an external audit of everything under `contracts/src`
(generated verifiers included) and of the Noir circuits.

## Tooling and how to rerun

| check | command | result (2026-11-20, commit d64a9af + docs) |
|---|---|---|
| forge tests (incl. real UltraHonk proofs, invariants) | `pnpm contracts:test` | 77 passed |
| Slither 0.11, High/Medium/Low detectors | `pnpm contracts:slither` | 0 open findings (51 contracts, 59 detectors) |
| dependency advisories (prod) | `pnpm run audit` | 0 open, 4 triaged (below) |
| secrets in git history | `gitleaks detect` | no leaks (all commits) |
| mainnet fork rehearsal (Safe 2/3, guards, preflight, timelock) | `contracts/script/rehearse-mainnet.sh` | PASSED |
| verifier reproducibility (nargo 1.0.0 / bb 6.0.0) | `contracts/script/audit-bundle.sh` | identical to a fresh rebuild |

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

- Mainnet owner/guardian guard accepted EIP-7702 EOAs (found by the mainnet fork rehearsal: the anvil test accounts
  carry a 7702 delegation on 4663, so `code.length != 0` let a plain key pass as "Safe"). Deploy scripts now use
  `script/lib/Accounts.sol` `isContract` (rejects `0xef0100 || delegate`), and `preflight.sh` treats such code as an
  EOA. Locked by `script/rehearse-mainnet.sh` ("EOA owner refused").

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

- Owner keys: SettlementFactory, ShieldedVault and ProofRegistry are owned by the AdminGate behind a TimelockController
  (testnet: 1-of-1 Safe, 1 day delay, verified by `preflight.sh` and the monitor; mainnet: >= 2-of-3 Safe, 48 h). Tighten is
  instant via the guardian, loosen only after the delay (docs/OPERATIONS.md "Governance"). AgentAccount is owned by its
  user's own key by design.
- Generated verifiers (UltraHonk) and Noir circuits are trusted as generated in this internal pass; circuit soundness is
  in the external audit scope (docs/AUDIT_SCOPE.md). Byte-level reproducibility of the verifiers is checked by
  `audit-bundle.sh`.
- REST v1 state (webhooks, rate limits, idempotency) is in memory; horizontal scaling needs a shared store.
- Session caps assume USDG = 1 USD.
- The ERC-4337 path is unit-tested against a pranked EntryPoint, not yet through a live bundler.

## Invariants (M6b, `contracts/test/Invariants.t.sol`)

Stateful fuzzing with handlers; default profile 256 runs x 64 calls, `ci` profile 512 x 128.

| suite | handler actions | invariants |
|---|---|---|
| EscrowInvariants | create / createAndFund, fund (either side), cancel, refund, time warp | escrow holds exactly the deposits of open deals; USDG and NVDA conserved across buyer, seller, escrow; escrow `closed` <=> registry terminal status; `isFinal` only for Settled |
| AgentInvariants | session approve (granted and foreign spender, 0..2x daily), transfer, native value, time warp | no successful move breaks per-call, per-UTC-day or recipient rules; no allowance to a foreign spender; no token or ETH leaves the account; `remainingToday` within caps |

Both suites have an `afterInvariant` non-vacuity check (handlers swallow reverts, so a run that never succeeds
would otherwise pass). Mutation check: lifting the daily cap to 2x, or dropping the seller refund in
`_returnDeposits`, each makes the matching invariant fail.

## Monitoring (M6c)

`/api/health` + alert webhook cover RPC liveness/head age, bytecode at deployed addresses, the escrow log watcher and webhook delivery backlog; see API_SPEC "Health and alerting". Verified live on anvil: stale `shielded-chain-31337.json` flagged (proofRegistry has no code), killing anvil fired rpc/code alerts, restart resolved them once.

## CI

`.github/workflows/ci.yml`: web (audit, lint, typecheck, test, build), contracts (`forge fmt --check`, sizes,
`FOUNDRY_PROFILE=ci forge test`), slither (`contracts/script/slither.sh`, fails on Medium+), secrets (gitleaks).
`forge fmt --check` had been failing since M3 on the generated `TransactVerifier.sol` plus two hand-written files;
generated verifiers are now in `[fmt].ignore`.
