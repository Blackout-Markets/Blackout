# BLACKOUT documentation

Start with [Getting started](GETTING_STARTED.md), then pick the surface you build on.

## Guides

| Guide | What it covers |
| --- | --- |
| [Getting started](GETTING_STARTED.md) | Install, run the app, run every test suite, deploy locally |
| [Contracts](CONTRACTS.md) | On-chain modules, settlement lifecycle, conditions, mainnet addresses |
| [REST API](API_SPEC.md) | `/api/v1` routes, auth, idempotency, rate limits, keeper, discovery files |
| [TypeScript SDK](SDK.md) | `@blackout/sdk`: markets, private RFQ, settlement, agreements, agents, webhooks |
| [MCP server](MCP.md) | `blackout-mcp` for Claude Desktop / Cursor, the 20 tools and their safety pipeline |
| [Webhooks](WEBHOOKS.md) | 21 event types, delivery format, signature verification |

## Specifications

| Spec | Topic |
| --- | --- |
| [Architecture](ARCHITECTURE.md) | Layers, milestones and design decisions |
| [Agent policy](AGENT_POLICY_SPEC.md) | Owner-signed agent policy and the evaluation pipeline |
| [Key management](KEY_MANAGEMENT_SPEC.md) | Coordination, spending and viewing keys |
| [Shielded state](SHIELDED_STATE_SPEC.md) | Notes, nullifiers, Merkle tree, `ShieldedVault` |
| [Proof conditions](PROOF_CONDITION_SPEC.md) | `ProofRegistry`, proof types, `ProofCondition` |
| [Proof circuits](PROOF_CIRCUITS_SPEC.md) | Noir circuits: funding, authorization, eligibility, price limit |
| [Receipts](RECEIPT_SPEC.md) | Public settlement receipts rebuilt from chain data |
| [ZK stack decision](ZK_STACK_DECISION.md) | Why Noir + UltraHonk |

## Security and operations

| Doc | Topic |
| --- | --- |
| [Security review](SECURITY_REVIEW.md) | Internal review, tooling, triaged findings, invariants |
| [Internal audit](INTERNAL_AUDIT.md) | Line-by-line internal audit notes |
| [Audit scope](AUDIT_SCOPE.md) | Contract inventory and trust assumptions for an external audit |
| [Operations](OPERATIONS.md) | Governance, incident response, mainnet plan, monitoring |
| [Disclosure policy](../SECURITY.md) | How to report a vulnerability |

> The contracts are internally reviewed and **not externally audited**.
