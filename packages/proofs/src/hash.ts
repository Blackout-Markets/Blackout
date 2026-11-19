import { encodeAbiParameters, encodePacked, keccak256, type Address, type Hex } from "viem";

/** Matches ProofRegistry.publicSignalsHashOf: keccak256(abi.encodePacked(bytes32[])). */
export function publicSignalsHash(publicInputs: readonly Hex[]): Hex {
  return keccak256(encodePacked(["bytes32[]"], [publicInputs]));
}

/** Matches ProofRegistry.proofIdOf. */
export function proofIdOf(proofTypeId: Hex, psh: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [proofTypeId, psh]));
}

/** ProofCondition params: abi.encode(bytes32 proofType, bytes32 publicSignalsHash). */
export function proofConditionParams(proofTypeId: Hex, psh: Hex): Hex {
  return encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [proofTypeId, psh]);
}

const CONDITIONS = [
  {
    type: "tuple[]",
    components: [
      { name: "module", type: "address" },
      { name: "params", type: "bytes" },
    ],
  },
] as const;

export type ConditionArg = { module: Address; params: Hex };

/** keccak256(abi.encode(Condition[])). The empty list is the commitment for condition-free settlements. */
export function conditionCommitment(conditions: readonly ConditionArg[]): Hex {
  return keccak256(encodeAbiParameters(CONDITIONS, [conditions]));
}

/** Matches the SettlementReceipt event: keccak256(abi.encode(id, termsHash, chainid, block.timestamp)). */
export function receiptHash(settlementId: Hex, termsHash: Hex, chainId: number, timestamp: number): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint256" }],
      [settlementId, termsHash, BigInt(chainId), BigInt(timestamp)],
    ),
  );
}
