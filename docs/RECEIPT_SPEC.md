# BLACKOUT Receipt Spec (v1)

Status: M4d. Code: `packages/proofs/src/receipt.ts`, schema `packages/schemas/src/proof.ts` (`BlackoutReceipt`).

A receipt is a machine-readable statement that a settlement is final and which proofs gated it. It is never
stored or signed by BLACKOUT: it is rebuilt from chain data on every request, so anyone with an RPC endpoint can
reproduce it and check a claimed receipt (`verifyReceipt`).

## Sources of truth

| Field                   | Source                                                                                  |
|-------------------------|-----------------------------------------------------------------------------------------|
| settlementId            | request                                                                                 |
| txHash, blockNumber     | the `SettlementReceipt(settlementId, termsHash, receiptHash)` log of the settling module |
| module, kind            | log emitter: `BilateralEscrow` → BILATERAL_ESCROW, `AgreementEngine` → AGREEMENT          |
| timestamp               | block timestamp of that log                                                             |
| receiptHash             | event value, recomputed as `keccak256(abi.encode(id, termsHash, chainid, timestamp))`; mismatch = error |
| privateTermsCommitment  | `termsHash` from the event                                                              |
| market                  | escrow: `deliverToken`; agreement: `asset` (decoded from calldata)                      |
| conditionCommitment     | `keccak256(abi.encode(Condition[]))`; the empty list for escrow                         |
| verifiedProofs          | each `ProofCondition` in the agreement, resolved through `ProofRegistry.getRecord`       |
| termsVisibility         | `PUBLIC_CALLDATA` for every T1 settlement (see Honesty rules)                           |
| finalState              | always `SETTLED`: no receipt exists for any other state                                  |

## Build procedure

1. `getLogs(SettlementReceipt, settlementId)` over the escrow and engine, from the deployment block.
   No log → `NOT_SETTLED` (HTTP 404).
2. Recompute `receiptHash`. Mismatch → `MISMATCH` (409).
3. Agreements: decode the settling transaction as `AgreementEngine.finalize(id, Agreement)`. Then require
   `hashAgreement(Agreement) == termsHash`, so the conditions in the receipt are exactly the ones the contract enforced.
   If finalize came through another contract (a 4337 account or a multicall), the calldata cannot be recovered and the
   result is `UNRECOVERABLE` (422). Pass the terms explicitly in a later version.
4. For each condition whose module is the deployed `ProofCondition`, decode `(proofTypeId, publicSignalsHash)`,
   derive `proofId = keccak256(abi.encode(proofTypeId, publicSignalsHash))`, and read the registry record. It must exist
   and its `issuedAt` must not be later than the settlement timestamp. The `verifier` field is the address stored in the
   record, which is the verifier that checked the proof.
5. Validate with the zod schema and return.

## Proof type ids

`proofTypeId = keccak256(utf8(label))`. Labels are versioned, and a new circuit version gets a new id: the registry never
re-binds a verifier. Table: `packages/proofs/src/types.ts`. An unknown id is returned as raw bytes32 in `type`.

| type              | label                                   |
|-------------------|-----------------------------------------|
| SHIELDED_TRANSACT | blackout.proof.shielded-transact.v1     |
| FUNDING           | blackout.proof.funding.v2               |
| OWNERSHIP         | blackout.proof.ownership.v1             |
| ELIGIBILITY       | blackout.proof.eligibility.v1           |
| CREDENTIAL        | blackout.proof.credential.v1            |
| AGENT_AUTHORIZATION | blackout.proof.agent-authorization.v1 |
| SETTLEMENT_DEPENDENCY | blackout.proof.settlement-dependency.v1 |
| PRICE_LIMIT       | blackout.proof.price-limit.v1           |

SHIELDED_TRANSACT (M3), FUNDING, AGENT_AUTHORIZATION and ELIGIBILITY (M4b, PROOF_CIRCUITS_SPEC.md) have deployed
verifiers. OWNERSHIP, CREDENTIAL, SETTLEMENT_DEPENDENCY and PRICE_LIMIT have none yet.

## Interfaces

- SDK: `buildReceipt(client, contracts, settlementId)` and `verifyReceipt(client, contracts, claimed)`. The second
  returns `{ ok, mismatches[], actual }`.
- HTTP: `GET /api/receipts/:settlementId?chainId=<id>`. The chain defaults to testnet 46630. Responses: 400 bad id or
  chain, 404 not deployed or not settled, 409 mismatch, 422 unrecoverable, 502 RPC failure.
- UI: `/receipts/:settlementId?chainId=<id>`.
- Optional `&block=<n>`: the block holding the SettlementReceipt (from the finalize/release tx). Only that block is
  scanned, so receipts older than the provider's log-scan budget still resolve. Ids the SettlementRegistry does not
  report as Settled return 404 at once, with no log scan.
- Contract addresses come from `contracts/deployments/{chain,shielded-chain}-<id>.json` (including `deployBlock`).

## Honesty rules

- "VERIFIED" appears only for a proof whose registry record exists. That record exists only if the bound onchain verifier
  returned true.
- Terms show "SHIELDED" only when `termsVisibility == SHIELDED`. T1 terms travel in public calldata, so today's receipts
  say "COMMITTED · public calldata".
- Nothing in a receipt is reported by a client or by the relay. A field that cannot be derived from the chain makes the
  build fail.

## Demo

`packages/proofs/scripts/receipt-demo.ts` (local anvil): the agreement is gated on the real M3 UltraHonk proof, and
finalize is refused before the proof exists. The proof is then submitted and verified, the agreement settles, and the
receipt is built. `verifyReceipt` passes, while a tampered claim fails on `conditionCount` and `verifiedProofs`.
