import { BlackoutReceipt, type VerifiedProof } from "@blackout/schemas";
import {
  decodeAbiParameters,
  decodeFunctionData,
  getAbiItem,
  getAddress,
  isAddressEqual,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { AGREEMENT_ENGINE_ABI, BILATERAL_ESCROW_ABI, PROOF_REGISTRY_ABI } from "./abi";
import { conditionCommitment, proofIdOf, receiptHash, type ConditionArg } from "./hash";
import { LogRangeError, scanLogs } from "./logs";
import { proofTypeOf } from "./types";

export type ReceiptContracts = {
  escrow?: Address;
  engine?: Address;
  proofRegistry?: Address;
  proofCondition?: Address;
  /** SettlementRegistry: when set, an id that is not Settled fails fast with NOT_SETTLED instead of a log scan. */
  registry?: Address;
  /** Block that holds the SettlementReceipt, if the caller knows it (e.g. from the finalize tx): scans only that block. */
  atBlock?: bigint;
  /** First block to scan for SettlementReceipt (the deployment block). */
  fromBlock?: bigint;
  /** Max blocks per eth_getLogs request (providers cap it; Alchemy free tier = 10). Default 10 000. */
  logRange?: bigint;
  /** Max eth_getLogs requests per lookup before giving up with UNRECOVERABLE. */
  maxLogRequests?: number;
};

export class ReceiptError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "NOT_SETTLED" | "UNRECOVERABLE" | "MISMATCH",
  ) {
    super(message);
  }
}

const SETTLEMENT_RECEIPT = getAbiItem({ abi: AGREEMENT_ENGINE_ABI, name: "SettlementReceipt" });

type Agreement = {
  payer: Address;
  payee: Address;
  asset: Address;
  amount: bigint;
  deadline: bigint;
  salt: Hex;
  conditions: readonly ConditionArg[];
};

/**
 * Build the receipt for a settled settlement from chain data only (brief §10.4, docs/RECEIPT_SPEC.md).
 *
 * 1. Find the module's SettlementReceipt log for `settlementId` (escrow or agreement engine).
 * 2. Recompute the event's receiptHash from (id, termsHash, chainId, block timestamp).
 * 3. Agreements: decode the finalize calldata, check hashAgreement(terms) equals the logged termsHash, then
 *    resolve every ProofCondition to its ProofRegistry record. A proof is listed only when the registry holds it,
 *    it was issued at or before the settlement block, and its verifier matches the record.
 */
const SETTLED = 4; // Status.Settled in ISettlementRegistry
const REGISTRY_STATUS_ABI = [
  {
    type: "function",
    name: "statusOf",
    stateMutability: "view",
    inputs: [{ name: "settlementId", type: "bytes32" }],
    outputs: [{ name: "", type: "uint8" }],
  },
] as const;

export async function buildReceipt(
  client: PublicClient,
  contracts: ReceiptContracts,
  settlementId: Hex,
): Promise<BlackoutReceipt> {
  const modules = [contracts.escrow, contracts.engine].filter((a): a is Address => !!a);
  if (!modules.length) throw new ReceiptError("no settlement modules configured", "NOT_FOUND");

  // A settlement id emits one SettlementReceipt: scan newest-first in provider-sized windows, stop at the first hit.
  const fetchLogs = (range: { fromBlock: bigint; toBlock: bigint }) =>
    client.getLogs({ address: modules, event: SETTLEMENT_RECEIPT, args: { settlementId }, ...range });
  if (contracts.registry) {
    const status = await client.readContract({
      address: contracts.registry,
      abi: REGISTRY_STATUS_ABI,
      functionName: "statusOf",
      args: [settlementId],
    });
    if (status !== SETTLED) {
      throw new ReceiptError("no SettlementReceipt for this id (not settled, or wrong chain)", "NOT_SETTLED");
    }
  }
  let logs: Awaited<ReturnType<typeof fetchLogs>>;
  try {
    logs = await scanLogs({
      client,
      fromBlock: contracts.atBlock ?? contracts.fromBlock ?? 0n,
      toBlock: contracts.atBlock,
      maxRange: contracts.logRange,
      maxRequests: contracts.maxLogRequests,
      newestFirst: true,
      stop: (found) => found.some((l) => !l.removed),
      fetch: fetchLogs,
    });
  } catch (e) {
    if (e instanceof LogRangeError) throw new ReceiptError(e.message, "UNRECOVERABLE");
    throw e;
  }
  const log = logs.find((l) => !l.removed);
  if (!log || log.blockNumber == null || !log.transactionHash) {
    throw new ReceiptError("no SettlementReceipt for this id (not settled, or wrong chain)", "NOT_SETTLED");
  }
  const termsHash = log.args.termsHash as Hex;
  const [block, tx, chainId] = await Promise.all([
    client.getBlock({ blockNumber: log.blockNumber }),
    client.getTransaction({ hash: log.transactionHash }),
    client.getChainId(),
  ]);
  const timestamp = Number(block.timestamp);
  const rh = receiptHash(settlementId, termsHash, chainId, timestamp);
  if (rh.toLowerCase() !== (log.args.receiptHash as Hex).toLowerCase()) {
    throw new ReceiptError("receiptHash in the event does not match its inputs", "MISMATCH");
  }

  const isEngine = !!contracts.engine && isAddressEqual(log.address, contracts.engine);
  let conditions: readonly ConditionArg[] = [];
  let market: Address | undefined;
  const verifiedProofs: VerifiedProof[] = [];

  if (isEngine) {
    const a = decodeAgreement(tx.to, tx.input, contracts.engine!);
    const h = await client.readContract({
      address: contracts.engine!,
      abi: AGREEMENT_ENGINE_ABI,
      functionName: "hashAgreement",
      args: [a],
    });
    if (h.toLowerCase() !== termsHash.toLowerCase()) {
      throw new ReceiptError("finalize calldata does not hash to the settled terms", "MISMATCH");
    }
    conditions = a.conditions;
    market = getAddress(a.asset);
    for (const c of conditions) {
      if (!contracts.proofCondition || !isAddressEqual(c.module, contracts.proofCondition)) continue;
      verifiedProofs.push(await resolveProof(client, contracts, c.params, timestamp));
    }
  } else {
    const t = decodeEscrowTerms(tx.to, tx.input, contracts.escrow!);
    if (t) market = getAddress(t.deliverToken);
  }

  return BlackoutReceipt.parse({
    version: 1,
    settlementId,
    chainId,
    txHash: log.transactionHash,
    blockNumber: Number(log.blockNumber),
    module: getAddress(log.address),
    kind: isEngine ? "AGREEMENT" : "BILATERAL_ESCROW",
    market,
    timestamp,
    conditionCommitment: conditionCommitment(conditions),
    conditionCount: conditions.length,
    verifiedProofs,
    privateTermsCommitment: termsHash,
    termsVisibility: "PUBLIC_CALLDATA",
    receiptHash: rh,
    finalState: "SETTLED",
  });
}

async function resolveProof(
  client: PublicClient,
  contracts: ReceiptContracts,
  params: Hex,
  settledAt: number,
): Promise<VerifiedProof> {
  if (!contracts.proofRegistry) throw new ReceiptError("proof condition used but no registry configured", "UNRECOVERABLE");
  const [typeId, psh] = decodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], params);
  const proofId = proofIdOf(typeId, psh);
  const r = await client.readContract({
    address: contracts.proofRegistry,
    abi: PROOF_REGISTRY_ABI,
    functionName: "getRecord",
    args: [proofId],
  });
  if (r.issuedAt === 0n || Number(r.issuedAt) > settledAt) {
    throw new ReceiptError(`proof ${proofId} is not in the registry before settlement`, "MISMATCH");
  }
  return {
    type: proofTypeOf(typeId) ?? typeId,
    proofTypeId: typeId,
    proofId,
    verifier: getAddress(r.verifier),
    publicSignalsHash: psh,
    result: true,
  };
}

function decodeAgreement(to: Address | null, input: Hex, engine: Address): Agreement {
  if (!to || !isAddressEqual(to, engine)) {
    throw new ReceiptError("finalize was not a direct call to the engine; pass the agreement terms", "UNRECOVERABLE");
  }
  const d = decodeFunctionData({ abi: AGREEMENT_ENGINE_ABI, data: input });
  if (d.functionName !== "finalize") throw new ReceiptError("settling call is not finalize", "UNRECOVERABLE");
  return d.args[1] as Agreement;
}

function decodeEscrowTerms(to: Address | null, input: Hex, escrow: Address) {
  if (!to || !isAddressEqual(to, escrow)) return undefined;
  try {
    const d = decodeFunctionData({ abi: BILATERAL_ESCROW_ABI, data: input });
    const t = d.args?.[d.functionName === "createAndFund" ? 0 : 1] as { deliverToken?: Address } | undefined;
    return t?.deliverToken ? { deliverToken: t.deliverToken } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Verifier SDK method: rebuild the receipt from chain data and compare it field by field with a claimed one.
 * Returns the list of fields that differ (empty means the claim is exactly what the chain says).
 */
export async function verifyReceipt(
  client: PublicClient,
  contracts: ReceiptContracts,
  claimed: BlackoutReceipt,
): Promise<{ ok: boolean; mismatches: string[]; actual: BlackoutReceipt }> {
  const actual = await buildReceipt(client, contracts, claimed.settlementId as Hex);
  const norm = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "string" ? x.toLowerCase() : x));
  const mismatches = (Object.keys(actual) as (keyof BlackoutReceipt)[]).filter(
    (k) => norm(actual[k]) !== norm(claimed[k]),
  );
  return { ok: mismatches.length === 0, mismatches, actual };
}
