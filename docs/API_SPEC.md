# BLACKOUT REST API v1 (M5b)

Handler: `packages/api` (`createApi(deps) -> (Request) => Response`), mounted by `apps/web/src/app/api/v1/[[...path]]/route.ts`.
Client: `packages/sdk` (`new Blackout({ baseUrl, chainId, signer, coordinationKey, walletClient, publicClient })`).

## Principles
- Non-custodial. The server never holds a key and never sends a transaction. Writes are either EIP-712
  signed coordination requests (verified by the relay, see PRIVATE_RFQ_SPEC) or return an **unsigned**
  transaction (`PreparedTx`) with a plain-language `summary` and any ERC-20 approval it needs.
- Private by default. RFQ size/limit and quotes travel only as ciphertext; reads of the inbox need a signed
  `ReadRequest` in `authorization: Blackout <base64url(JSON)>`. No signature -> 401, not a party -> 404.
- `?chainId=` on every call (default 46630). Unsupported chains -> 400 `UNSUPPORTED_CHAIN`.
- Errors: `{ "error": { "code", "message" } }` with HTTP status.
- `Idempotency-Key` on any POST: same key + same request replays the first response (header
  `idempotent-replay: true`, errors included); same key + different body -> 422 `IDEMPOTENCY_CONFLICT`.
  Kept 24 h in process memory.
- Body limit 256 KiB.

## Routes
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | /markets | - | registry for chainId |
| GET | /markets/:symbolOrAddress | - | shared symbol -> 409 `AMBIGUOUS_SYMBOL` |
| POST | /keys | EIP-712 KeyRequest | register coordination key |
| GET | /keys/:owner | - | public key |
| POST | /rfqs | EIP-712 RfqRequest | |
| GET | /rfqs, /rfqs/:id | signed read | caller's inbox only |
| POST | /rfqs/:id/quotes | EIP-712 QuoteRequest | `quote.rfqId` must match path |
| POST | /quotes/:id/accept | EIP-712 AcceptRequest | maker only |
| POST | /rfqs/:id/cancel, /rfqs/:id/settlement | EIP-712 | |
| GET | /settlements/:id | - | `OPEN / PARTIALLY_FUNDED / CLOSED` from BilateralEscrow |
| POST | /settlements/:id/fund | body `{from, terms}` | terms must hash to the deal; returns PreparedTx + approval |
| POST | /settlements/:id/refund | body `{from, terms}` | only after deadline |
| GET | /receipts/:id | - | public receipt (no size/price) |
| GET | /agents/:agent/policy?account=&token= | - | on-chain session + remaining limits |
| POST | /agents/:agent/simulate | owner-signed policy + agent-signed request | dry-run of the section 11.2 pipeline, nothing executes |

Not in v1 (501 `NOT_IN_V1`): `intents`, `agreements`, `proofs`, `counter`, `finalize`
(T1 escrow settles atomically on the second fund).

## SDK safety
`settlement.execute(tx)` refuses unless `confirm: true`; checks wallet == `tx.from` and chain; simulates
before sending; sends the approval only if allowance is short. `dryRun: true` sends nothing.

## Limits
- Idempotency and relay state are in-memory (single process). No API keys / rate limits yet (M5d with webhooks).
- The relay serves 46630 only; on anvil the settlement/receipt routes work, RFQ routes return 400.

## MCP server (M5c, apps/mcp)
`createBlackoutMcp(ctx)` / stdio `blackout-mcp` (env: BLACKOUT_API_URL, BLACKOUT_RPC_URL, BLACKOUT_AGENT_KEY,
BLACKOUT_ACCOUNT, BLACKOUT_POLICY, BLACKOUT_USD_TOKEN). The model picks tools, never raw transactions.
Write tools: validate input -> deterministic quote checks (size, limit, AgentAccount on the agent side) ->
owner-signed policy through the 11.2 engine -> simulate -> risk summary -> act. `dryRun` stops before acting;
`idempotencyKey` replays the first result. Funds move only via `AgentAccount.executeAsSession`; the agent key
holds gas only. Tools from 11.3 outside v1 return `NOT_IN_V1` with a reason. `submit_quote` is dry-run only.
Demo: anvil + DeployT1, then `DEMO_PRIVATE_KEY=0x… pnpm --filter @blackout/mcp demo`.
