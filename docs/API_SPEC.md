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
| POST | /quotes/:id/accept | EIP-712 AcceptRequest | maker only; a replaced quote -> 409 |
| POST | /quotes/:id/counter | EIP-712 CounterRequest | maker only; price sealed to the quoter; RFQ -> NEGOTIATING; max 5 per quote |
| POST | /quotes/:id/revise | EIP-712 ReviseRequest | quoter only; `:id` = quote being replaced; new quote goes through the normal quote checks |
| POST | /rfqs/:id/cancel, /rfqs/:id/settlement | EIP-712 | |
| GET | /settlements/:id | - | `OPEN / PARTIALLY_FUNDED / CLOSED` from BilateralEscrow |
| POST | /settlements/:id/fund | body `{from, terms}` | terms must hash to the deal; returns PreparedTx + approval |
| POST | /settlements/:id/gasless | body `{from, terms, permitDeadline?}` | gasless step 1: EIP-712 `Fund(bytes32 settlementId,address party)` for domain "BLACKOUT BilateralEscrow" v1, plus an EIP-2612 `Permit` for the leg amount when the token supports it (`permit: null` otherwise: approve once). 409 `GASLESS_NOT_DEPLOYED` on an escrow without `fundFor` |
| POST | /settlements/:id/fund-for | body `{party, terms, signature, permitSignature?, permitDeadline?, from?}` | gasless step 2: verifies the Fund signature (EOA or ERC-1271), returns the `fundFor` PreparedTx for any relayer `from`; tokens move only from `party` to escrow (401 `BAD_SIGNATURE`) |
| POST | /settlements/:id/refund | body `{from, terms}` | only after deadline |
| GET | /receipts/:id | - | public receipt (no size/price) |
| GET | /agents/:agent/policy?account=&token= | - | on-chain session + remaining limits |
| POST | /agents/:agent/simulate | owner-signed policy + agent-signed request | dry-run of the section 11.2 pipeline, nothing executes |

Not in v1 (501 `NOT_IN_V1`): `intents`, `proofs`, `finalize`
(T1 escrow settles atomically on the second fund).

## Negotiation (counter / revise)
The maker answers a quote with `Counter {counterId, rfqId, quoteId, recipient, ciphertextHash, expiresAt}`; the
envelope (`blackout/counter/v1` AAD) carries `{payAmount, note?}` and only the quoter can open it. The quoter answers
with a new quote plus `Revise {rfqId, replaces, quoteId}`; the relay retires the old quote (listed in `replaced` in the
inbox) and it can no longer be accepted. A failed revision leaves the old quote live. Inbox items carry `counters`
(sent by the maker / received by the quoter) and `replaced`. SDK: `rfq.counter`, `rfq.getCounters`, `rfq.revise`.
MCP: `blackout_counter_quote`, `blackout_get_counters`, `blackout_revise_quote` (dry-run only, like submit_quote).

## Agreements (AgreementEngine templates)
| Method | Path | Notes |
|---|---|---|
| GET | /agreements/templates | `arbiter_escrow, delivery_vs_payment, milestone, panel, payer_or_arbiter, after_deal, time_lock, performance_bond, optimistic, price_trigger` with their params and `available` (all modules deployed on the chain) |
| POST | /agreements | `{template, params} \| {conditions}` + `payer, payee, asset, amount, deadline` -> `{agreement, termsHash, steps:[approve, create]}`; asset and every module must be allowlisted in the factory |
| POST | /agreements/:id/status | body `{agreement}` -> per-condition `met`, registry status, `canFinalize`, `canRefund`; wrong struct -> 409 `TERMS_MISMATCH` |
| POST | /agreements/:id/attest | body `{from}` -> unsigned `AttestationCondition.attest(id)` |
| POST | /agreements/:id/object | body `{from}` -> unsigned `ObjectionCondition.object(id)` |
| POST | /agreements/vesting | body `{payer, payee, asset, amount, firstUnlock, tranches (1..24), interval (>=60 s), claimWindow? (>=3600 s, default 30 days)}` -> `{total, tranches[{unlockAt, amount, agreement, termsHash}], steps}`: one approve of the total, then one `create` per time-locked tranche (remainder on the last). Not revocable; an unclaimed tranche is refundable to the payer after unlockAt + claimWindow |
| POST | /agreements/:id/trigger | body `{from, params, roundId?}` (params = the price condition's encoded params; roundId defaults to the feed's latest) -> unsigned `PriceTriggerCondition.trigger(id, params, roundId)`, which latches a fresh post-creation crossing; when the server has an RPC it simulates the call first and answers 409 `TRIGGER_NOT_MET` if that round would revert |
| POST | /agreements/:id/finalize, /refund | body `{agreement, from}`; refused with 409 `CONDITIONS_UNMET` / `PAST_DEADLINE` / `NOT_EXPIRED` / `CLOSED` instead of a reverting tx |

Condition specs: `time_after {at}`, `before {at}`, `attest {by}`, `deal_settled {settlementId}`,
`unless {by, notBefore}` (ObjectionCondition: met from `notBefore` unless `by` objected before it),
`price {feed, direction: above|below, threshold, maxAge, notBefore}` (PriceTriggerCondition: met while the feed's latest
round is a crossing at most `maxAge` old reported after `notBefore`, or once such a round was latched via `trigger`), and groups
`all|any {of}` / `threshold {k, of}` (CompositeCondition, max 8 per group, 4 levels). `termsHash` equals
`AgreementEngine.hashAgreement` (vector locked in packages/api/test/agreements.test.ts; every template is checked
against the deployed engine by `pnpm --filter @blackout/api e2e:agreements`). The id of a created agreement is
`topics[1]` of `SettlementFactory.SettlementCreated` in the create receipt (`GET /api/agreements/created?tx=`).
MCP: `blackout_agreement_templates`, `blackout_create_agreement` (funds move only via the AgentAccount session; the
policy must allow the asset as a market and AgreementEngine as a contract, and the session must grant
`create`/`refund` selectors), `blackout_get_agreement`, `blackout_refund_agreement`.

## Agreement keeper
`AgreementKeeper` (packages/api/src/keeper.ts) indexes agreements from `SettlementCreated` logs plus the create
transaction input (direct `create` or `AgentAccount.executeAsSession(..., engine, 0, create(...))`), keeps only ids the
engine has a record for and whose recovered struct hashes to it, and plans `finalize` (all conditions hold, before the
deadline) or `refund` (after it). Both calls are permissionless and pay only the named payee / payer; the keeper key
pays gas and never receives funds. CLI: `RPC_URL=… pnpm --filter @blackout/api keeper` (plan only) or with
`KEEPER_PRIVATE_KEY=… … keeper --send --loop 30`. Agreements created through other wrappers are reported as
`unrecoverable` and must be finalized by a party.

Hosted keeper: the web server runs the same keeper in-process when `KEEPER_PRIVATE_KEY` is set (off otherwise).
Env: `KEEPER_CHAIN_ID` (default 46630), `KEEPER_INTERVAL` seconds (default 30, min 10), `KEEPER_FROM_BLOCK` (default the
deployment's `deployBlock`), `KEEPER_MIN_BALANCE` ETH (default 0.0002; below it `balance.low` is true and a warning is logged once); mainnet 4663 also needs `KEEPER_ALLOW_MAINNET=1`. Each action is simulated before it is
sent. `GET /api/keeper` -> `{enabled, chainId, address, intervalSec, ticks, lastTick, balance{wei, eth, low, minWei}, lastError, recent[{id, kind,
amount, to, hash, status}], disabledReason}`; it never returns the key, and RPC URLs in errors are masked.

## Discovery
`/llms.txt`, `/openapi.json` (OpenAPI 3.1) and `/.well-known/agent-card.json` are generated at request time from the
same route table as /developers and from `contracts/deployments/*-46630.json`.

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

## API keys and rate limits (M5d)

- Keys come from `BLACKOUT_API_KEYS="name:key,name2:key2"` (keys at least 16 chars). Sent as `x-api-key`.
- No keys configured: reads and writes are open; webhooks answer 401 (they need a key owner).
- Keys configured: GETs stay open, every non-GET needs a key (`401 API_KEY_REQUIRED`); an unknown key is `401 BAD_API_KEY`.
- Token bucket per key (120/min) or per client IP without a key (30/min). Over the limit: `429 RATE_LIMITED`. Successful responses carry `x-ratelimit-remaining`.
- Idempotency keys are scoped per API key owner.

## Webhooks (M5d, brief 11.6)

| method | path | |
|---|---|---|
| POST | /webhooks | `{ url, events[] }` -> subscription including `secret` (returned only here) |
| GET | /webhooks | the caller's subscriptions, without secrets |
| DELETE | /webhooks/:id | remove |
| GET | /webhooks/:id/deliveries | last 100 deliveries: status, attempts, lastError |
| POST | /webhooks/:id/test | sends a `webhook.test` event now |

Events: `intent.created, intent.expired, quote.received, quote.countered, quote.accepted, proof.required, proof.verified, settlement.funded, settlement.ready, settlement.finalized, settlement.refunded, policy.denied`. Emitted today: intent.created, quote.received (also on revise), quote.countered, quote.accepted (REST writes), policy.denied (agents simulate), settlement.funded / finalized / refunded (T1 escrow log watcher). The rest are reserved.

Delivery: `POST` JSON `{ id, type, createdAt, chainId, data }`. `data` carries ids, statuses and tx hashes, never terms, sizes or prices.
Headers: `blackout-webhook-id` (stable across retries; dedupe on it) and `blackout-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, id + "." + t + "." + body)>`. Verify with `verifyWebhook` from `@blackout/sdk` (5 min tolerance, constant-time compare). Non-2xx or timeout (5 s) retries after 10 s, 1 min, 5 min, 30 min, then `failed`. Production accepts only https on public hosts; redirects are not followed.

Limits: subscriptions, queue and dedupe set live in server memory (restart clears them); at most 10 subscriptions per key.

## Health and alerting (M6c)

`GET /api/health` (no auth, `cache-control: no-store`) returns `{status, checkedAt, checks[]}`; HTTP 503 when any critical check is firing, so uptime probes can hit it directly. `?fresh=1` re-evaluates instead of serving the last snapshot. Payloads carry names, counts and addresses only, never webhook secrets or event bodies.

| Check | Severity | Fails when |
|---|---|---|
| `rpc:<chain>` | critical | RPC unreachable or head older than `BLACKOUT_MAX_HEAD_AGE_SEC` (default 120) |
| `code:<chain>:escrow/engine/proofRegistry` | critical | deployed address has no bytecode (wrong chain, stale deployments json) |
| `watcher:<chain>` | warning | escrow log poller erroring |
| `webhooks` | warning | deliveries failed or pending too long |

A check alerts only after consecutive failures (anti-flap), fires once and resolves once. Transitions POST `{text, content, alert}` to `BLACKOUT_ALERT_WEBHOOK_URL` (Slack- and Discord-compatible), else go to the server log. Interval: `BLACKOUT_MONITOR_INTERVAL_MS` (default 30000). State is in-memory per process; addresses are read from `contracts/deployments` at process start, so restart after a redeploy.

## Vault and session events (M6d)

Webhook event types added: `shielded.commitment` `{vault, commitment, index}`, `shielded.nullifier` `{vault, nullifier}` (public chain values only; the encrypted note is never forwarded), and `session.granted` `{account, agent, epoch, policyHash, validAfter, validUntil}`, `session.revoked` `{account, agent, epoch}`, `session.executed` `{account, agent, policyHash, target, selector}`. All carry `txHash` and `blockNumber`. The vault watcher starts when `shielded-chain-<id>.json` has `ShieldedVault`; AgentAccounts are watched only from the explicit list `BLACKOUT_WATCH_ACCOUNTS="0x…,0x…"` (a topic-only filter would accept spoofed events from any contract). Each watcher has its own health check `watcher:<chain>:<escrow|vault|agents>`.

## Governance events (M7b)

When `contracts/deployments/governance-chain-<id>.json` exists, the server watches the TimelockController that
sits in front of AdminGate (docs/OPERATIONS.md "Governance"). It scans from the deploy block, so the queue is
complete after a restart.

| Event | Data (plus `timelock`, `id`, `txHash`, `blockNumber`) |
|---|---|
| `governance.scheduled` | `index`, `via` (AdminGate, if the call goes through it), `target` (managed contract), `selector`, `data`, `value`, `delay` (s) |
| `governance.executed` | `index`, `via`, `target`, `selector` |
| `governance.cancelled` | (id only) |

Health check `governance:<chain>` (severity `warning`): it is failing while any change is queued, with detail
`N queued: <selector> on <target> in <s>s | READY`. That means one alert when a change is scheduled and one
RESOLVED when it is executed or cancelled. Every op is re-read from `getTimestamp(id)` (0 cancelled, 1 done),
so a missed log cannot leave a stale entry. A queued change only degrades status (`/api/health` stays 200).
The watcher's own liveness is `watcher:<chain>:timelock`.

## GET /api/governance?chainId= (M7c)

This endpoint is read-only and needs no key. It returns `{deployed:false}` when no governance json exists for
the chain. Otherwise it returns the gate, timelock, guardian, `minDelay`, and for each managed contract its
owner, `gated` and `pendingOwner`. It also returns `queue`: the scheduled ops still live per
`getTimestamp(id) > 1`, each with `call` (decoded name), `contract`, `readyAt`, `ready` and `txHash`. The
Intended for external dashboards and uptime probes. An unknown chainId returns 400; an RPC failure returns 502.
