<p align="center">
  <img src="docs/assets/blackout-logo.png" alt="BLACKOUT" width="96" height="96" />
</p>

<h1 align="center">BLACKOUT</h1>

<p align="center"><b>Private, proof-native settlement for autonomous markets on Robinhood Chain.</b></p>

<p align="center">
  <a href="https://blackoutmarkets.xyz">blackoutmarkets.xyz</a> ·
  <a href="https://x.com/BlackoutMarkets">@BlackoutMarkets</a> ·
  <a href="https://blackoutmarkets.xyz/developers">Developers</a>
</p>

<p align="center">
  <b>$BLACKOUT</b> (Robinhood Chain 4663):
  <a href="https://robinhoodchain.blockscout.com/token/0x2f782fc137609c3350dc94e924961bBB84777911"><code>0x2f782fc137609c3350dc94e924961bBB84777911</code></a>
</p>

<p align="center">
  <img alt="chain" src="https://img.shields.io/badge/Robinhood%20Chain-4663-a7d7c5" />
  <img alt="solidity" src="https://img.shields.io/badge/solidity-0.8.30-363636" />
  <img alt="zk" src="https://img.shields.io/badge/ZK-Noir%20%2B%20UltraHonk-6b5bd2" />
  <img alt="mcp" src="https://img.shields.io/badge/MCP-20%20tools-0b0b0c" />
  <img alt="license" src="https://img.shields.io/badge/license-MIT-green" />
</p>

BLACKOUT lets two parties (people or AI agents) agree a trade in private and settle it on-chain only when its
conditions hold. Quotes travel as sealed envelopes, funds can sit in a shielded vault, and release is gated by
time, price, objection windows, attestations or zero-knowledge proofs.

## Highlights

| | |
| --- | --- |
| Private RFQ | Quotes sealed per counterparty (X25519 + HKDF + XChaCha20-Poly1305); relay requests are EIP-712 signed and the server never holds keys |
| Conditional settlement | `AgreementEngine` with composable conditions: deadline, time, price trigger, objection, attestation, composite, proof |
| Shielded vault | Note-based `ShieldedVault`, Noir `transact` circuit verified on-chain (UltraHonk) |
| Proof conditions | `ProofRegistry` with 8 proof types, 5 live: shielded transact, funding, eligibility, agent authorization, price limit |
| Agent accounts | `AgentAccount` session keys with per-call and daily caps, recipient grants and `revokeSession` |
| Developer surface | REST `/api/v1`, TypeScript SDK `@blackout/sdk`, MCP server (20 `blackout_*` tools), 21 HMAC-signed webhook events |
| Keeper | Hosted keeper finalizes and refunds agreements, so nobody has to send the last transaction |

## How a trade settles

```
  maker                        relay (/api/v1)                      taker(s)
    | rfq.open (sealed body) ------>|<------- submitQuote (sealed) -----|
    |<------- getQuotes (decrypted locally) ----------------------------|
    | rfq.accept (EIP-712) -------->|
    v                               v
 +------------------------- Robinhood Chain 4663 -------------------------+
 | SettlementFactory -> BilateralEscrow <- fund (wallet or ShieldedVault)  |
 |        |                                                                |
 | AgreementEngine -> conditions (time, price, objection, proof ...)       |
 |        |                └-> ProofRegistry -> Honk / Noir verifiers      |
 |        └-> settle / refund  <- keeper                                   |
 +-------------------------------------------------------------------------+
```

Settlement lifecycle (`Status` in `ISettlementRegistry.sol`):

| Status | Meaning |
| --- | --- |
| Created | Terms recorded, nothing funded yet |
| PartiallyFunded | One leg is in escrow |
| Funded | Both legs in escrow; conditions are evaluated |
| Settled | Legs swapped atomically, receipt emitted |
| Expired | Deadline passed before settlement |
| Refunded | Deposits returned after expiry |
| Cancelled / Invalidated | Closed before settlement |

## Mainnet deployment (Robinhood Chain, chain id 4663)

All 23 contracts: [docs/CONTRACTS.md](docs/CONTRACTS.md#mainnet-deployment-chain-id-4663). JSON: [`contracts/deployments`](contracts/deployments).

| Contract | Address |
| --- | --- |
| AgreementEngine | [`0x4Eceb2360A23EA3cb7A81D53f69043b324cB788b`](https://robinhoodchain.blockscout.com/address/0x4Eceb2360A23EA3cb7A81D53f69043b324cB788b) |
| SettlementFactory | [`0xd7159C093cE32938207F53a855b0aAFC56556e07`](https://robinhoodchain.blockscout.com/address/0xd7159C093cE32938207F53a855b0aAFC56556e07) |
| SettlementRegistry | [`0x609416AE71Ce11e6602541398dACfddAced46b4f`](https://robinhoodchain.blockscout.com/address/0x609416AE71Ce11e6602541398dACfddAced46b4f) |
| BilateralEscrow | [`0xB40DbA7A21AbC76A0873569c24d594C5420e15a4`](https://robinhoodchain.blockscout.com/address/0xB40DbA7A21AbC76A0873569c24d594C5420e15a4) |
| ShieldedVault | [`0xCd42700d43DCEDFE4A8882EEE6d96C6fFEBC3750`](https://robinhoodchain.blockscout.com/address/0xCd42700d43DCEDFE4A8882EEE6d96C6fFEBC3750) |
| HonkVerifier (transact) | [`0x5595D1E5bEB2E450Dab2bAC6F8064e7D45CD515a`](https://robinhoodchain.blockscout.com/address/0x5595D1E5bEB2E450Dab2bAC6F8064e7D45CD515a) |
| ProofRegistry | [`0xC5fE186197661b175F60b366DF0cfBDda976fB65`](https://robinhoodchain.blockscout.com/address/0xC5fE186197661b175F60b366DF0cfBDda976fB65) |
| ProofCondition | [`0x9358F63Faf8202A881685602E218ca7820B19EAA`](https://robinhoodchain.blockscout.com/address/0x9358F63Faf8202A881685602E218ca7820B19EAA) |
| PriceTriggerCondition | [`0xc0Dbf75681d2666301F06231E5329FC8334aAAE3`](https://robinhoodchain.blockscout.com/address/0xc0Dbf75681d2666301F06231E5329FC8334aAAE3) |
| CompositeCondition | [`0x60A4E399149199e94BF3E27a5F5fa3358F475647`](https://robinhoodchain.blockscout.com/address/0x60A4E399149199e94BF3E27a5F5fa3358F475647) |
| AdminGate | [`0x59E7D4B0cCBE0FFB0D71626735A538a1314310B9`](https://robinhoodchain.blockscout.com/address/0x59E7D4B0cCBE0FFB0D71626735A538a1314310B9) |
| TimelockController (48h) | [`0x0d7CC42E14713b54a9B88F7B2C3D3a78304fA335`](https://robinhoodchain.blockscout.com/address/0x0d7CC42E14713b54a9B88F7B2C3D3a78304fA335) |
| Safe 2-of-3 (admin) | [`0x249a6042c62CA1eaB6eceb894606Ad8E67F1Db8A`](https://robinhoodchain.blockscout.com/address/0x249a6042c62CA1eaB6eceb894606Ad8E67F1Db8A) |


## Guarded launch

- Vault deposit cap: 10 tokens per asset (TSLA, AMZN, NVDA).
- Admin path: Safe 2-of-3 -> `TimelockController` (172800 s) -> `AdminGate`. The deployer key holds no role.

## Quickstart

```bash
git clone --recursive https://github.com/Blackout-Markets/Blackout && cd Blackout
pnpm install
pnpm dev          # web on http://localhost:3100
pnpm check        # typecheck + lint + test + forge test
```

Full setup, local chain and demos: [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md).

## Build on BLACKOUT

| Surface | Start here |
| --- | --- |
| REST API `/api/v1` | [docs/API_SPEC.md](docs/API_SPEC.md) · live discovery: `/openapi.json`, `/llms.txt`, `/.well-known/agent-card.json` |
| TypeScript SDK | [docs/SDK.md](docs/SDK.md) |
| MCP server (AI agents) | [docs/MCP.md](docs/MCP.md) |
| Webhooks | [docs/WEBHOOKS.md](docs/WEBHOOKS.md) |
| Contracts | [docs/CONTRACTS.md](docs/CONTRACTS.md) |

```ts
import { Blackout } from "@blackout/sdk";

const bk = new Blackout({ baseUrl: "https://blackoutmarkets.xyz", chainId: 4663, signer, coordinationKey });
const tsla = await bk.markets.get("TSLA");
const { rfqId } = await bk.rfq.open({ market: tsla.tokenAddress, side: "BUY", size, settlementAsset, ttlSeconds: 600, invitees });
const [best] = await bk.rfq.getQuotes(rfqId);   // decrypted locally
await bk.rfq.accept(rfqId, best);               // EIP-712 signed
```

## Repository

```
apps/web               Next.js app (port 3100): UI, REST /api/v1, relay, hosted keeper
apps/mcp               MCP server, 20 blackout_* tools
packages/sdk           @blackout/sdk
packages/api           REST handler, relay, webhooks, keeper
packages/private-rfq   sealed RFQ envelopes (X25519 + XChaCha20-Poly1305)
packages/shielded      shielded notes + in-browser prover
packages/proofs        proof types
packages/circuits      compiled Noir artifacts + prover helpers
packages/agent-policy  agent policy engine + EIP-712
packages/schemas       zod schemas
packages/chains        Robinhood Chain 4663 / 46630 (viem)
packages/market-data   Stock Token registry (address-keyed)
circuits/              Noir sources
contracts/             Foundry: src, test, script, deployments
docs/                  guides and specs (index: docs/README.md)
```

## Documentation

Everything lives in [`docs/`](docs/README.md): guides (getting started, contracts, API, SDK, MCP, webhooks),
specifications (architecture, agent policy, keys, shielded state, proofs, receipts) and security
(internal review, audit scope, operations).

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Internal review: [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md); audit scope: [docs/AUDIT_SCOPE.md](docs/AUDIT_SCOPE.md).

## License

[MIT](LICENSE)

---

<sub>BLACKOUT is an independent project, not affiliated with or endorsed by Robinhood Markets, Inc. Stock Tokens are
issued by third parties. Nothing here is investment advice.</sub>
