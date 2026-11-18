# BLACKOUT Architecture (living document)

Status: M0. This document tracks what exists. Target design is in design notes §6.

## Layers and milestones

| Layer (brief)                     | Milestone | Where                                   | State   |
|-----------------------------------|-----------|-----------------------------------------|---------|
| Foundation: monorepo, design, wallet | M0     | apps/web, packages/*                    | live    |
| T1 Settlement core                | M1        | contracts/src (Factory, Escrow, Agreement, Registry) | next |
| T2 Private market (RFQ, quotes)   | M2        | apps/api, packages/crypto (@noble)      | planned |
| T3 ZK shielded layer              | M3        | circuits/ (Noir + Barretenberg, benchmarked first) | planned |
| T4 Proof engine and receipts      | M4        | contracts + packages/proof-client       | planned |
| T5 Agents: ERC-4337, policy, MCP, SDK | M5    | apps/mcp, packages/sdk, packages/agent-policy | planned |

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
