# BLACKOUT × zkPass integration

Status: **in code, tested, not deployed**. Contracts, adapter, API, SDK, MCP tools and UI surfaces exist in this repo
with tests. Nothing is deployed on Robinhood Chain yet and no real end-to-end zkPass proof has been run through
BLACKOUT yet (needs a zkPass DevHub app id and schemas — see §20). Do not call this live until the mainnet evidence
section is filled in.

## 1. Overview

zkPass TransGate runs a zkTLS (3-party TLS) session between the user's browser/app and an HTTPS source (an exchange,
a bank, an account page) and returns a result signed by zkPass nodes. BLACKOUT uses that result as an input:

- **Proof-gated settlement** — `ZkPassProofCondition` is an AgreementEngine condition. The agreement only finalizes
  while a valid zkPass receipt of the required schema, bound to that agreement and to the required wallet, exists.
- **Proof-gated agent authority** — `AgentProofGate` owns an AgentAccount. A session key can only be granted together
  with a fresh zkPass proof for the principal's wallet; the proof is consumed by the grant. After that the normal
  AgentAccount policy (targets, per-call cap, daily cap, window, revocation) applies unchanged.

The private value (balance, account status) never reaches BLACKOUT or the chain. What is on chain: schema id, zkPass
task id, user hash (`uHash`), public-fields hash, recipient wallet, validator address and signatures.

## 2. Threat model

| threat | mitigation |
|---|---|
| forged proof | verify zkPass allocator signature over `(taskId, schemaId, validator)` and validator signature over `(taskId, schemaId, uHash, publicFieldsHash, recipient)`; low-s and EIP-191 checks |
| replay | one zkPass task id registers once, ever; agent gate consumes its receipt on the session grant |
| proof for another deal | receipt is bound to one 32-byte binding (agreement id or gate binding) |
| proof for another wallet | signed `recipient` must equal the agreement subject / gate principal |
| stale proof | `maxAge` measured from on-chain registration; short windows recommended |
| schema confusion | schema id is signed and checked against the allowed id |
| raw data leak | server normalizes to a log-safe receipt; `rawValue` is always `null`; no source data in logs, MCP or LLM prompts |
| front-running | subject is fixed; an attacker can only burn a task id (griefing, never theft); register in the same action when possible |

Not defended: a compromised zkPass allocator/validator key, a lying source, or a schema whose assertion does not match
its label. Those are zkPass/source trust assumptions, stated in §18.

## 3. zkPass / zkTLS concepts

- **zkTLS / 3P-TLS** — the user's browser proves a fact about an authenticated HTTPS response without sending the
  response itself to the verifier.
- **TransGate** — the zkPass client that runs the session and returns a signed result.
- **Schema** — a zkPass-side assertion (e.g. "balance >= threshold", "account is verified"). The predicate lives in
  the schema, not in BLACKOUT; BLACKOUT checks the schema id.
- **Allocator** — zkPass's `EVMTaskAllocator` (`0x19a567b3b212a5b35bA0E3B600FbEd5c2eE9083d`) picks the validator.
- **Normalized receipt** — BLACKOUT's provider-neutral view of the result (§6).

## 4. Supported proof schemas

Schemas are configured per deployment with `BLACKOUT_ZKPASS_SCHEMAS` (JSON array). Two are required before launch:

| use | example schema | predicate | gates |
|---|---|---|---|
| settlement | Proof of Assets | `balance >= threshold` | high-value settlement / collateral / RFQ eligibility |
| agent | Verified Account | `account satisfies required verification state` | session grant for proof-gated agent authority |

`GET /proofs/schemas` is the source of truth for a deployment. A schema id is the stable key; the label/predicate are
display strings.

## 5. Client integration

The browser is the only place a proof is generated. `POST /proofs/zkpass/prepare` returns `launch.args`:

```ts
import { TransgateConnect } from "@zkpass/transgate-js-sdk";

const pre = await bk.proofs.zkpass.prepare({ schemaId, subject: wallet, maxAgeSeconds: 3600 });
if (!pre.ready) throw new Error(`not configured: ${pre.missing.join(", ")}`);
const result = await new TransgateConnect(pre.launch!.args.appId).launch(
  pre.launch!.args.schemaId,
  pre.launch!.args.recipient,
);
```

The SDK is intentionally not bundled into the web app (it pulls web3/TON dependencies). The Proof Center therefore
shows the real readiness and accepts a TransGate result JSON produced by the client; wiring the in-page launch button
is a one-file change once the app id exists. Raw source data must never be posted to BLACKOUT.

## 6. Proof normalization

`packages/proofs/src/zkpass.ts` maps a TransGate result into:

```ts
interface BlackoutExternalProofReceipt {
  provider: "zkpass";
  proofId: string;          // deterministic id from the signed fields
  schemaId: string;
  taskId: string;
  subject: string;          // recipient wallet
  publicFieldsHash: string;
  issuedAt: number;
  validator: string;
  predicateLabel: string;
  status: "VALID" | "INVALID" | "EXPIRED" | "CONSUMED";
  providerPayloadHash: string;
}
```

`logSafe(receipt)` is what crosses the API/MCP boundary: status, predicate, proof id, schema id, timestamps, subject.
Never the payload or the public field values.

## 7. Proof verification

Two levels:

1. **Off-chain pre-check** — `POST /proofs/zkpass/verify` applies the same signature and binding checks as the contract
   and returns the log-safe receipt. This is what the Proof Center shows.
2. **On-chain verification** — `ExternalProofRegistry.registerZkPass` verifies again on chain and stores the receipt
   bound to a 32-byte binding. `ZkPassProofCondition.isMet` then gates finalization.

Public wording until §20 is done: **"zkPass proof verified and used by BLACKOUT"**, not "verified directly on
Robinhood Chain".

## 8. Replay protection

- A zkPass `taskId` can register once, ever (`ExternalProofRegistry`).
- There is one receipt per `(binding, schema)`; re-registering the same pair is rejected.
- `AgentProofGate.grantSessionWithProof` consumes the receipt in the same transaction that grants the session.
- One-time use is exposed in the requirement/prepare response; short `maxAge` limits the window.

## 9. Identity binding

The proof's signed `recipient` must equal the intended BLACKOUT actor:

- settlement: the agreement's subject wallet (`ZkPassProofCondition` params),
- agent: the principal wallet passed to `AgentProofGate`,
- API: `recipient` / `subject` is required and validated before normalization.

A valid proof for an unrelated wallet is rejected (`WrongSubject`).

## 10. Settlement integration

The agreement compiler accepts a zkPass condition:

```json
POST /api/v1/agreements
{
  "template": "time_lock",
  "params": { "unlockAt": 1760000000 },
  "payer": "0x…", "payee": "0x…", "asset": "0x…", "amount": "10",
  "deadline": 1760086400,
  "extraConditions": [
    { "type": "zkpass", "schemaId": "proof-of-assets", "subject": "0x…", "maxAge": 3600 }
  ]
}
```

It compiles to `ZkPassProofCondition` params `(bytes32 schemaId, address subject, uint64 maxAge)` and is offered in
the settlement composer only when the condition is deployed and allow-listed. The composer shows the condition chain
(VERIFIED / WAITING) per agreement. Stateless helpers for a settlement id:

- `POST /settlements/:id/proof-requirements` — preflight (same shape as prepare),
- `GET /settlements/:id/proof-requirements?schemaId=&subject=&maxAge=` — on-chain `met` + condition params.

## 11. Agent integration

`AgentProofGate` owns an AgentAccount and exposes `grantSessionWithProof(proof, …)`: verify → bind → consume →
`grantSession`. A session can only exist with a fresh proof. Read-only status:

```text
GET /agents/:agent/proof-policy?account=0x…&binding=0x…&schemaId=…&subject=0x…&maxAge=3600
→ { gate: "LIVE"|"PLANNED", requirement: { met, condition } }
```

The Agent Control Center renders the gate honestly: `REQUIRED` only when the gate contract is deployed, otherwise
`PLANNED`, with the CTA disabled. A write path for `grantSessionWithProof` is not offered in v1 because it needs a
deployed gate and the owner's session parameters.

## 12. API (`?chainId=`, `/api/v1`)

| route | what |
|---|---|
| `GET /proofs/providers` | `LIVE` only when the contract exists in `deployments/zkpass-chain-<id>.json`; TransGate `CONNECTED` only with app id + schemas |
| `GET /proofs/schemas` | configured schemas and app id (`null` until registered) |
| `POST /proofs/zkpass/prepare` | `{schemaId, subject, binding?, maxAgeSeconds?}` → readiness, TransGate launch args, verify call, condition params, missing owner actions |
| `POST /proofs/zkpass/verify` | `{schemaId, recipient, result, binding?}` → log-safe receipt + optional unsigned `registerZkPass` tx |
| `GET /proofs/zkpass/requirement` | `?binding&schemaId&subject&maxAge` → `{met}` + condition params |
| `POST /settlements/:id/proof-requirements` | preflight bound to the settlement id |
| `GET /settlements/:id/proof-requirements` | on-chain requirement status bound to the settlement id |
| `GET /agents/:agent/proof-policy` | gate status + optional requirement |
| `GET /proofs/:receiptId` | on-chain receipt (`ExternalProofRegistry.getReceipt`): subject, schema, task id, consumer, `state` Fresh / Expiring Soon / Expired / Consumed (`?maxAge=`) |
| `POST /proofs/:receiptId/consume` | `{from}` → unsigned `consume(receiptId)`; refused unless `from` is the consumer named at registration |
| `POST /settlements/:id/proof-requirements/check` | `{agreement}` → every ZkPassProofCondition in the struct checked on chain (`VERIFIED` / `REQUIRED`); emits `settlement.proof_requirement_met` / `_failed` |
| `GET /proof-gates/:gate` | AgentProofGate: principal, schema, linked AgentAccount, grants, next binding |
| `POST /proof-gates/:gate/session-with-proof` | `{from, agent, result, policyHash, calls[], limits[], validAfter?, validUntil?}` → unsigned `grantSessionWithProof` for the principal; the proof is pre-checked (`PROOF_REJECTED`), only the principal may request it (`NOT_PRINCIPAL`), at least one call and one limit are required |

Errors: `NOT_CONFIGURED` (no zkPass config on the server), `UNKNOWN_SCHEMA`, `NOT_DEPLOYED`, `BAD_REQUEST`,
`NOT_FOUND`, `CONSUMED`, `NOT_CONSUMER`, `NOT_PRINCIPAL`, `PROOF_REJECTED`, `WRONG_SCHEMA`. The server never signs:
every write is an unsigned tx the wallet sends.

## 13. SDK

`@blackout/sdk`:

```ts
await bk.proofs.providers();
await bk.proofs.schemas();
await bk.proofs.zkpass.prepare({ schemaId, subject, binding?, maxAgeSeconds? });
await bk.proofs.zkpass.verify({ schemaId, recipient, result, binding? });
await bk.proofs.zkpass.requirement({ binding, schemaId, subject, maxAge? });

await bk.settlement.proofRequirements.prepare(settlementId, { schemaId, subject });
await bk.settlement.proofRequirements.get(settlementId, { schemaId, subject });

await bk.agents.proofPolicy(agent, account, { binding, schemaId, subject, maxAge? });

await bk.proofs.get(receiptId, maxAge?);                         // on-chain receipt + freshness
await bk.proofs.prepareConsume(receiptId, consumer);             // unsigned consume()
await bk.proofs.settlementRequirements(settlementId, agreement); // every zkPass condition, on chain
await bk.proofs.gate(gate);                                      // AgentProofGate state
await bk.proofs.prepareSessionWithProof(gate, { from, agent, result, policyHash, calls, limits });
```

The SDK never sees raw source data; `verify` takes the TransGate result the user's own browser produced.

## 14. MCP (`@blackout/mcp`)

All zkPass tools are read-only (nothing is signed or sent); the model never receives raw private values:

| tool | what |
|---|---|
| `blackout_list_proof_schemas` | schemas + honest module status |
| `blackout_prepare_zkpass_proof` | preflight; returns launch args and condition params |
| `blackout_verify_external_proof` | checks a TransGate result; `rawValue` is always `null` |
| `blackout_get_proof_requirement` | on-chain requirement status |
| `blackout_get_agent_proof_policy` | proof-gated authority status for an AgentAccount |
| `blackout_get_proof_receipt` | on-chain receipt + freshness state |
| `blackout_check_settlement_proofs` | every zkPass requirement of an agreement, checked on chain |
| `blackout_request_proof_gated_session` | prepares (never sends) the principal's `grantSessionWithProof`; the agent cannot grant itself authority |

Example result: `{"provider":"zkpass","predicate":"balance >= threshold","result":true,"rawValue":null,"expiresIn":3120}`.

## 15. Webhooks

Uses the existing HMAC-signed webhook hub; payloads carry ids, hashes and status only.

| event | source |
|---|---|
| `proof.requested` | `POST /proofs/zkpass/prepare` (only when the server is ready) |
| `proof.verified`, `proof.failed` | `POST /proofs/zkpass/verify` |
| `proof.registered`, `proof.consumed` | chain watcher on ExternalProofRegistry (`ProofRegistered`, `ProofConsumed`) |
| `agent.session_unlocked_by_proof` | chain watcher on AgentProofGates listed in `BLACKOUT_WATCH_PROOF_GATES` |
| `settlement.proof_requirement_met`, `_failed` | `POST /settlements/:id/proof-requirements/check` |

Not emitted: `proof.generated` (happens in the user's TransGate client, BLACKOUT never sees it), `proof.expiring` /
`proof.expired` (freshness is a per-requirement `maxAge`, not a property of the proof; read `GET /proofs/:id?maxAge=`).

## 16. Contracts

| path | role |
|---|---|
| `contracts/src/proofs/zkpass/ZkPassVerifier.sol` | on-chain signature check (allocator + validator), EIP-191, low-s |
| `contracts/src/proofs/zkpass/ExternalProofRegistry.sol` | verify on registration, store receipt bound to one binding, task-id replay guard, optional consume |
| `contracts/src/proofs/zkpass/ZkPassProofCondition.sol` | `isMet(agreementId, abi.encode(schemaId, subject, maxAge))` |
| `contracts/src/proofs/zkpass/AgentProofGate.sol` | `grantSessionWithProof` = verify + bind + consume + grantSession |
| `contracts/script/DeployZkPass.s.sol` | deploys verifier/registry/condition; prints the timelock calldata to allow-list the condition on mainnet |

Tests: `contracts/test/ZkPass.t.sol`, `packages/proofs/test/zkpass.test.ts`, `packages/sdk/test/zkpass.test.ts`.

## 17. Known limitations

- **Trust in zkPass nodes**: the contract checks zkPass signatures; it does not re-run zkTLS. This is "zkPass result
  verified on Robinhood Chain", not "zkTLS proof verified on Robinhood Chain".
- **Freshness** is measured from on-chain registration (zkPass results carry no signed timestamp). Register right
  after proving and use a short `maxAge`.
- **Predicate lives in the schema**: BLACKOUT checks the id; publish schema ids and their assertions.
- **Griefing**: anyone holding a proof can register it to another binding and burn its task id (never theft).
- **Mobile/QR results** are not signature-checked client-side by the SDK; BLACKOUT checks them on chain anyway.
- **No in-page TransGate launch yet** (SDK not bundled; app id missing) and **no proof-gated session write path in v1**.

## 18. Security assumptions

- zkPass allocator/validator keys are honest and the schema assertion matches its published label.
- The HTTPS source truthfully reports the fact (zkTLS proves the response, not the source's honesty).
- The binding used for settlement is the agreement id / for agents the gate binding; do not reuse bindings.
- `maxAge` is short and one-time use is enabled for high-value actions.
- Chain reads come from a trusted RPC; receipts and requirements are rebuilt from chain data.

## 19. Example end-to-end flow

```text
1. prepare   POST /proofs/zkpass/prepare {schemaId, subject}       → ready, launch args, condition params
2. prove     browser TransGate.launch(appId, schemaId, wallet)    → signed result (raw value stays local)
3. verify    POST /proofs/zkpass/verify {schemaId, recipient, result, binding}
                                                                  → receipt VALID, registerTx
4. register  send registerTx from the subject wallet              → ExternalProofRegistry stores it
5. settle    AgreementEngine.finalize(id, agreement)              → ZkPassProofCondition must be met
6. receipt   GET /receipts/:id                                    → settlement receipt (no size/price)
```

Agent path: `grantSessionWithProof` replaces steps 3–5 and grants the session in the same transaction.

## 20. Mainnet proof links

Deployed on Robinhood Chain 4663 (`contracts/deployments/zkpass-chain-4663.json`):

| contract | address | deploy tx |
|---|---|---|
| ZkPassVerifier (zkPass EVM allocator `0x19a567b3b212a5b35bA0E3B600FbEd5c2eE9083d`) | `0xC164F5802e132Fa062b2B8BD428e4B5a9A1748d7` | `0x4fcda7e12a5c6fa12ae3b868d9ecf17d6583b57188796293956d237527c56719` |
| ExternalProofRegistry | `0x8E31D21F89ffD01962CcC7b7835e54F058927E23` | `0x9c051cdc85c4430f6e38c0972705e094d22f4ec2a9357b15f8831da25002b1e6` |
| ZkPassProofCondition | `0x15BFBD5B7835A2F0773949B01175051094eBF016` | `0xad5cd1b3e5220f035c3998690e677a84b037111778c869afc1bf34f387661d9e` |

Allow-listing the condition on the SettlementFactory is part of timelock operation
`0x6d510939ec9e684950e3b3899782fc8fec286cb98ac3e2f0dbbce4e71f7e0623`, scheduled by the Safe in
`0xc1b04e4bdc01ac2d22f7bc994b9cbe74fddf945ffcb1a848ac4029dc884eeb13` (2-of-3); executable after 2026-12-07 19:09:28 UTC
(`contracts/deployments/proof-types-4663-safe-execute.json`). Until then proof-gated settlement reports
`PENDING ALLOW-LIST`.

Still to fill in once an app id and schemas exist: one valid proof + settlement tx, one refused settlement, one granted
session, one refused session.

## What is still needed before "live"

1. zkPass DevHub project (app id, domain `blackoutmarkets.xyz`) and two schemas: Proof of Assets (balance threshold)
   and Verified Account. Owner action: log in at https://dev.zkpass.org with a wallet.
2. ~~Deploy `DeployZkPass` on 4663~~ (done, §20); execute the scheduled timelock batch after its delay.
3. Bundle the TransGate SDK in the web app and enable the in-page launch button (the prepare endpoint already returns
   the exact arguments).
4. Mainnet evidence (see §20).

Local evidence today: `pnpm --filter @blackout/sdk e2e:zkpass` on anvil (after DeployT1 + DeployZkPass with a local
`ZKPASS_ALLOCATOR`) runs the full SDK → REST → contracts path: settlement refused without proof, wrong-wallet proof
rejected, valid proof verified (raw value never returned) and registered, requirement VERIFIED, finalize pays out,
replay refused, a proof older than `maxAge` refused; gate read, wrong-wallet and non-principal session requests
refused, session granted by proof, agent within cap succeeds, over cap reverts, proof replay refused.
The allocator/validator there are local test keys: it proves BLACKOUT's handling, not a live zkPass node.
