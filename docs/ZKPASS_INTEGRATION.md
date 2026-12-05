# BLACKOUT × zkPass integration

Status: **in code, tested, not deployed**. Contracts and adapter are in this repo with tests; nothing is deployed on
Robinhood Chain yet, no real end-to-end zkPass proof has been run through BLACKOUT yet (needs a zkPass DevHub app id
and schemas, see "What is still needed"). Do not call this live until the mainnet evidence section is filled in.

## 1. Overview

zkPass TransGate runs a zkTLS (3-party TLS) session between the user's browser/app and an HTTPS source (an exchange,
a bank, an account page) and returns a result signed by zkPass nodes. BLACKOUT uses that result as an input:

- **Proof-gated settlement**: `ZkPassProofCondition` is an AgreementEngine condition. The agreement only finalizes
  while a valid zkPass receipt of the required schema, bound to that agreement and to the required wallet, exists.
- **Proof-gated agent authority**: `AgentProofGate` owns an AgentAccount. A session key can only be granted together
  with a fresh zkPass proof for the principal's wallet; the proof is consumed by the grant. After that the normal
  AgentAccount policy (targets, per-call cap, daily cap, window, revocation) applies unchanged.

The private value (balance, account status) never reaches BLACKOUT or the chain. What is on chain: schema id, zkPass
task id, user hash (`uHash`), public-fields hash, recipient wallet, validator address and signatures.

## 2. Components

| path | role |
|---|---|
| `contracts/src/proofs/zkpass/ZkPassVerifier.sol` | on-chain check of a TransGate EVM result: allocator signature over (taskId, schemaId, validator) and validator signature over (taskId, schemaId, uHash, publicFieldsHash, recipient), EIP-191, low-s. Same checks as zkPass's official `ProofVerifier` example. Allocator = zkPass `EVMTaskAllocator` `0x19a567b3b212a5b35bA0E3B600FbEd5c2eE9083d` (immutable). |
| `contracts/src/proofs/zkpass/ExternalProofRegistry.sol` | verifies on registration and stores a normalized receipt bound to one 32-byte binding (agreement id or gate grant). Replay: a zkPass task id registers once, ever. One receipt per (binding, schema). Optional consumer may mark it consumed. |
| `contracts/src/proofs/zkpass/ZkPassProofCondition.sol` | `isMet(agreementId, abi.encode(schemaId, subject, maxAge))` |
| `contracts/src/proofs/zkpass/AgentProofGate.sol` | owner of an AgentAccount; `grantSessionWithProof(proof, …)` = verify + bind + consume + `grantSession` |
| `contracts/script/DeployZkPass.s.sol` | deploys verifier, registry, condition; prints the timelock calldata to allow-list the condition on mainnet |
| `packages/proofs/src/zkpass.ts` | TypeScript adapter: `toProofStruct`, `verifyZkPass` (identical encoding to the contract), `normalize` → `BlackoutExternalProofReceipt`, `freshness`, `logSafe`, registry ABI |
| `contracts/test/ZkPass.t.sol`, `packages/proofs/test/zkpass.test.ts`, `packages/sdk/test/zkpass.test.ts` | tests |
| `packages/api/src/zkpass.ts` | REST: status, schemas, verify, on-chain requirement check |
| `apps/web/src/components/proofs/zkpass-verify.tsx`, `/proofs` | Proof Center zkPass panel (module status, privacy list, result check) |

## API (REST v1, `?chainId=`)

| route | what |
|---|---|
| `GET /proofs/providers` | zkPass module status per chain: `LIVE` only when the contract exists in `deployments/zkpass-chain-<id>.json`, otherwise `PLANNED` / `PENDING ALLOW-LIST`; TransGate `CONNECTED` only when an app id and schemas are configured |
| `GET /proofs/schemas` | configured schemas (`BLACKOUT_ZKPASS_SCHEMAS`) and the DevHub app id (`BLACKOUT_ZKPASS_APP_ID`) |
| `POST /proofs/zkpass/verify` | body `{schemaId, recipient, result, binding?}`. Same checks as ZkPassVerifier. Returns the log-safe receipt (`rawValue: null`) and, with a binding, the unsigned `registerZkPass` tx. Emits webhook `proof.verified` / `proof.failed` (ids only). |
| `GET /proofs/zkpass/requirement` | `?binding&schemaId&subject&maxAge` → `{met}` from `ExternalProofRegistry.isValidFor` + the agreement condition params |

SDK: `bk.proofs.providers()`, `bk.proofs.schemas()`, `bk.proofs.zkpass.verify(...)`, `bk.proofs.zkpass.requirement(...)`.
MCP (all read-only): `blackout_list_proof_schemas`, `blackout_verify_external_proof`, `blackout_get_proof_requirement`.
The model only ever gets status, predicate label, proof id and reason; `rawValue` is always null.

## 3. Flow

```text
browser: TransgateConnect(appId).launch(schemaId, wallet)      zkPass TransGate, zkTLS with the source
   → result {taskId, uHash, publicFieldsHash, recipient, validatorAddress, allocatorSignature, validatorSignature}
   → normalize(requirement, result)                             off-chain pre-check, receipt for the UI (no raw data)
   → ExternalProofRegistry.registerZkPass(proof, binding, consumer)   on-chain verification + binding
   → settlement: AgreementEngine.finalize(id, agreement)        ZkPassProofCondition must be met
   → agent:      AgentProofGate.grantSessionWithProof(proof, …) one proof, one session
```

## 4. Security properties (each has a test)

| property | how | test |
|---|---|---|
| real zkPass result verifies | official allocator + published zkPass example result | `test_realZkPassResultVerifies`, adapter test |
| tampered result rejected | any change to signed fields breaks the validator signature | `test_invalidSignaturesRejected` |
| wrong allocator / malformed signature rejected | recover != allocator, length/s/v checks | `test_invalidSignaturesRejected` |
| identity binding | proof's signed `recipient` must equal the agreement's subject / gate principal | `test_settlement_wrongSubject…`, `test_agent_noProofNoAuthority` |
| deal binding | receipt bound to one agreement id; a proof for another deal does not count | `test_settlement_wrongSubjectSchemaDealAndStaleRejected` |
| schema binding | schema id is signed and checked | same + `WrongSchema` |
| replay | task id registers once; gate consumes its receipt | `test_replayAndDoubleBindingRejected`, `test_agent_validProof…` |
| freshness | `maxAge` from on-chain registration | `…Stale…` |
| policy still enforced | proof only unlocks `grantSession`; OverPerCall etc. still revert | `test_agent_validProofGrantsSessionPolicyStillEnforced` |
| no raw data in logs/MCP | `logSafe` exposes status/predicate only, `rawValue: null` | adapter test |

## 5. Known limitations (be explicit in public copy)

- **Trust in zkPass nodes**: the contract checks zkPass's signatures; it does not re-run zkTLS. It trusts the zkPass
  allocator key to assign an honest validator. This is "zkPass result verified on Robinhood Chain", not "zkTLS proof
  verified on Robinhood Chain".
- **Freshness** is measured from on-chain registration: zkPass results carry no signed timestamp. A proof generated
  long ago and registered now counts as fresh. Use one-time binding + short `maxAge` and register right after proving.
- **Predicate lives in the zkPass schema** (configured in zkPass DevHub), not in BLACKOUT. BLACKOUT checks the schema
  id; the meaning ("balance >= 10,000") is whatever that schema asserts. Publish schema ids and their assertions.
- Front-running: anyone holding a proof can register it to a different binding, which burns its task id (griefing,
  never theft: the subject is fixed). Register in the same transaction as the action, or via the gate.
- The mobile/QR TransGate path returns a result that the SDK does not signature-check client-side; BLACKOUT checks it
  on chain anyway (`registerZkPass` reverts on a bad signature).

## 6. What is still needed before "live"

1. zkPass DevHub project (app id, domain blackoutmarkets.xyz) and two schemas: Proof of Assets (balance threshold)
   and Verified Account. Owner action: login at https://dev.zkpass.org with a wallet.
2. Deploy `DeployZkPass` on 4663 (~1.8M gas) and schedule `factory.setCondition(ZkPassProofCondition, true)` through
   the Safe + 48 h timelock.
3. Web: in-page TransGate launch button (needs the app id; until then the Proof Center checks a pasted TransGate
   result), settlement composer condition, `/agents` gate panel.
4. Write paths: prepared txs for proof-gated session grants (SDK/MCP), lifecycle webhooks beyond verified/failed.
5. Mainnet evidence (`docs/proofs/zkpass-mainnet.md`): one agreement finalized with a real proof, one refused; one
   session granted with a proof, one refused. Tx hashes.
