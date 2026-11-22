# BLACKOUT Architecture (living document)

Status: M0 to M5 shipped; M4 complete (proof registry, circuits, composite conditions + private price limit, receipts, T4 acceptance suite, PROOF_CONDITION_SPEC.md). This document tracks what exists. Target design is in design notes §6.

## Layers and milestones

| Layer (brief)                     | Milestone | Where                                   | State   |
|-----------------------------------|-----------|-----------------------------------------|---------|
| Foundation: monorepo, design, wallet | M0     | apps/web, packages/*                    | live    |
| T1 Settlement core                | M1        | contracts/src (Factory, Escrow, Agreement, Registry) | live |
| T2 Private market (RFQ, quotes)   | M2        | packages/private-rfq, /api/coordination | live |
| T3 ZK shielded layer              | M3        | circuits/transact, ShieldedVault, @blackout/shielded | live |
| T4 Proof engine and receipts      | M4        | contracts/src/proofs, packages/proofs, packages/circuits, circuits/{funding,authorization,eligibility,price_limit}, /api/receipts, /receipts/[id] | done (T4 acceptance: contracts/test/T4Acceptance.t.sol) |
| T5 Agents: ERC-4337, policy, MCP, SDK | M5    | contracts/src/agents, packages/agent-policy, packages/api (REST v1, webhooks, API keys, rate limit), packages/sdk, apps/web/api/v1, apps/mcp, apps/web (app)/agents + developers | done |
| T6 Hardening: static analysis, deps, secrets | M6 | contracts/script/slither.sh, contracts/test/Invariants.t.sol, .github/workflows/ci.yml, docs/SECURITY_REVIEW.md, docs/OPERATIONS.md, contracts/script/preflight.sh, /api/health | done in repo (M6a-e); open: external audit, testnet run (timelock: M7a AdminGate) |

## Decisions so far

- Workspace packages ship TypeScript source with no emit. Next.js uses `transpilePackages`, and `declaration: false` in tsconfig.base.
- Wallet: wagmi `injected` + EIP-6963 discovery. No WalletConnect relay.
- Chain data: the official RPCs, then a keyless public fallback. Provider keys come only from env.
- Market registry: built from Robinhood's canonical asset list, keyed by (chainId, address).
  `findBySymbol` exists only as a display convenience.
- Privacy wording: "Private Coordination" until M3 ships real ZK. "Shielded" only after an onchain verifier exists.
  "BLACKOUT Mode" only when every element in brief §15 is functional.
- Database: SQLite for local and dev; schema kept portable to Postgres (brief §19).
- Contracts: solc 0.8.30, EVM target cancun. OpenZeppelin is pinned to the v5.7.0 tag. No upgradeable proxies for escrow.
  No admin withdraw path (brief §7.2).
- Proofs (M4a): ProofRegistry verifies once against the verifier bound to a proof type and stores only
  keccak256(publicInputs). proofId = keccak256(proofType, publicSignalsHash), so an agreement commits to the exact
  statement up front via ProofCondition params (proofType, publicSignalsHash). A type's verifier is fixed forever;
  the owner can only deactivate a type, never mark a proof valid. ProofCondition must be allowlisted with
  factory.setCondition before agreements can use it.
- Composite conditions + private price limit (M4c): CompositeCondition (AND/OR/THRESHOLD, nested, whole-tree allowlist check), DeadlineCondition, PriceLimitCondition (hidden limit, proven price bound to a fresh oracle round). See PROOF_CIRCUITS_SPEC.md.
- Proof circuits (M4b): funding, agent authorization and eligibility circuits share circuits/lib (M3 note and tree
  hashing). Funding goes through FundingVerifier (root must be known to the vault) and FundingCondition, because the
  prover picks the root after the agreement exists. The other two fit ProofCondition. See PROOF_CIRCUITS_SPEC.md.
- Receipts (M4d): rebuilt from chain data on every request, never stored or signed by BLACKOUT. See RECEIPT_SPEC.md.
  Deploy scripts record deployBlock so receipt log scans start at deployment.
