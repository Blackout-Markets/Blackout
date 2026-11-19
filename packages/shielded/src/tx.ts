import { Barretenberg, BackendType, UltraHonkBackend } from "@aztec-foundation/bb.js";

export { BackendType };
import { Noir, type CompiledCircuit, type InputMap } from "@noir-lang/noir_js";

export type { CompiledCircuit };
import { bytesToHex, encodeAbiParameters, hexToBytes, keccak256, zeroAddress, type Address, type Hex } from "viem";
import { FIELD_MODULUS, fieldToHex, nullifierOf, randomField, toField } from "./field";
import { commitmentOf, encryptNote, type Note, type ShieldedAddress, type ShieldedKeys } from "./keys";
import { TREE_DEPTH, type CommitmentTree } from "./tree";

/** Largest |extAmount| the vault accepts; keeps the field encoding unambiguous. */
export const MAX_EXT_AMOUNT = 2n ** 127n;

export type ExtData = {
  recipient: Address;
  extAmount: bigint; // > 0 deposit, < 0 withdrawal, 0 private transfer
  token: Address; // zero address for private transfers
  encryptedOutput1: Hex;
  encryptedOutput2: Hex;
};

export type ProofArgs = {
  proof: Hex;
  root: Hex;
  postRoot: Hex;
  nullifiers: readonly [Hex, Hex];
  commitments: readonly [Hex, Hex];
};

const EXT_DATA_ABI = [
  { type: "uint256" },
  { type: "address" },
  {
    type: "tuple",
    components: [
      { name: "recipient", type: "address" },
      { name: "extAmount", type: "int256" },
      { name: "token", type: "address" },
      { name: "encryptedOutput1", type: "bytes" },
      { name: "encryptedOutput2", type: "bytes" },
    ],
  },
] as const;

/** Mirrors ShieldedVault._extDataHash: keccak256(abi.encode(chainid, vault, ext)) mod p. */
export function extDataHash(chainId: number, vault: Address, ext: ExtData): bigint {
  return BigInt(keccak256(encodeAbiParameters(EXT_DATA_ABI, [BigInt(chainId), vault, ext]))) % FIELD_MODULUS;
}

export const assetOf = (token: Address) => BigInt(token);

export type SpendInput = { note: Note; leafIndex: number };
export type OutputSpec = { to: ShieldedAddress; amount: bigint };

export type TransactPlan = {
  inputs: InputMap;
  ext: ExtData;
  publicInputs: Hex[];
  outputs: [Note, Note];
  nullifiers: [bigint, bigint];
  commitments: [bigint, bigint];
  root: bigint;
  postRoot: bigint;
};

/**
 * Build the witness and public statement for one 2-in / 2-out transact.
 *  deposit:   inputs [],          extAmount = +x, outputs sum to x (+ inputs)
 *  transfer:  inputs [notes],     extAmount = 0
 *  withdraw:  inputs [notes],     extAmount = -x, outputs hold the change
 * Missing inputs/outputs are padded with zero-value notes, which reveal nothing on-chain.
 */
export function planTransact(p: {
  keys: ShieldedKeys;
  tree: CommitmentTree;
  token: Address;
  inputs: SpendInput[];
  outputs: OutputSpec[];
  extAmount: bigint;
  recipient?: Address;
  chainId: number;
  vault: Address;
}): TransactPlan {
  if (p.inputs.length > 2 || p.outputs.length > 2) throw new Error("at most 2 inputs and 2 outputs");
  if (p.extAmount >= MAX_EXT_AMOUNT || -p.extAmount >= MAX_EXT_AMOUNT) throw new Error("amount out of range");
  const asset = assetOf(p.token);
  const self = { owner: p.keys.owner, viewingKey: p.keys.viewing.publicKey };

  const ins: SpendInput[] = [...p.inputs];
  while (ins.length < 2)
    ins.push({ note: { asset, amount: 0n, owner: p.keys.owner, blinding: randomField() }, leafIndex: 0 });
  for (const i of ins) {
    if (i.note.asset !== asset) throw new Error("input note is for another asset");
    if (i.note.owner !== p.keys.owner) throw new Error("input note is not yours");
  }
  const outSpecs: OutputSpec[] = [...p.outputs];
  while (outSpecs.length < 2) outSpecs.push({ to: self, amount: 0n });
  const outNotes = outSpecs.map((o) => ({ asset, amount: o.amount, owner: o.to.owner, blinding: randomField() })) as [
    Note,
    Note,
  ];

  const sumIn = ins.reduce((a, i) => a + i.note.amount, 0n);
  const sumOut = outNotes.reduce((a, n) => a + n.amount, 0n);
  if (sumIn + p.extAmount !== sumOut) throw new Error(`value mismatch: ${sumIn} + ${p.extAmount} != ${sumOut}`);
  if (outNotes.some((n) => n.amount < 0n) || ins.some((i) => i.note.amount < 0n)) throw new Error("negative amount");

  const root = p.tree.root();
  const { pairIndex, path: insertPath } = p.tree.insertPath();
  const zeroPath = Array<bigint>(TREE_DEPTH).fill(0n);
  const inCommitments = ins.map((i) => commitmentOf(i.note));
  const nullifiers = ins.map((i, k) => nullifierOf(p.keys.spendSecret, inCommitments[k]!, BigInt(i.leafIndex))) as [
    bigint,
    bigint,
  ];
  const commitments = outNotes.map(commitmentOf) as [bigint, bigint];

  // post root: the next pair slot filled with the two outputs
  const after = p.tree.clone();
  after.insertPair(commitments[0], commitments[1]);
  const postRoot = after.root();

  const ext: ExtData = {
    recipient: p.recipient ?? zeroAddress,
    extAmount: p.extAmount,
    token: p.extAmount === 0n ? zeroAddress : p.token,
    encryptedOutput1: encryptNote(outNotes[0], outSpecs[0]!.to.viewingKey),
    encryptedOutput2: encryptNote(outNotes[1], outSpecs[1]!.to.viewingKey),
  };
  const publicAmount = toField(p.extAmount);
  const publicAsset = p.extAmount === 0n ? 0n : asset;
  const edh = extDataHash(p.chainId, p.vault, ext);

  const s = (x: bigint) => fieldToHex(x);
  const inputs: InputMap = {
    root: s(root),
    pre_root: s(root),
    post_root: s(postRoot),
    insert_pair_index: s(BigInt(pairIndex)),
    public_amount: s(publicAmount),
    public_asset: s(publicAsset),
    ext_data_hash: s(edh),
    nullifiers: nullifiers.map(s),
    out_commitments: commitments.map(s),
    asset: s(asset),
    in_amount: ins.map((i) => s(i.note.amount)),
    in_secret: ins.map(() => s(p.keys.spendSecret)),
    in_blinding: ins.map((i) => s(i.note.blinding)),
    in_index: ins.map((i) => s(BigInt(i.leafIndex))),
    in_path: ins.map((i) => (i.note.amount === 0n ? zeroPath : p.tree.path(i.leafIndex)).map(s)),
    out_amount: outNotes.map((n) => s(n.amount)),
    out_owner: outNotes.map((n) => s(n.owner)),
    out_blinding: outNotes.map((n) => s(n.blinding)),
    insert_path: insertPath.map(s),
  };
  const publicInputs = [
    root,
    root,
    postRoot,
    BigInt(pairIndex),
    publicAmount,
    publicAsset,
    edh,
    ...nullifiers,
    ...commitments,
  ].map(s);
  return { inputs, ext, publicInputs, outputs: outNotes, nullifiers, commitments, root, postRoot };
}

export const PROVER_SRS_SIZE = 2 ** 17; // bb loads compressed SRS in 2^17-point chunks

/** Noir witness generation + UltraHonk proving (keccak transcript, ZK) for the EVM verifier. */
export class TransactProver {
  private constructor(
    private readonly noir: Noir,
    private readonly backend: UltraHonkBackend,
    private readonly api: Barretenberg,
  ) {}

  /**
   * `srsSize` caps the KZG reference string fetched in the browser (bb.js defaults to a much larger one). The
   * transact circuit has 2^14 rows; 2^17 points (4 MB) is the smallest size bb accepts.
   */
  static async create(
    circuit: CompiledCircuit,
    opts: { threads?: number; srsSize?: number; logger?: (msg: string) => void; backend?: BackendType } = {},
  ): Promise<TransactProver> {
    const api = await Barretenberg.new({ srsSize: PROVER_SRS_SIZE, ...opts });
    return new TransactProver(new Noir(circuit), new UltraHonkBackend(circuit.bytecode, api), api);
  }

  async prove(plan: TransactPlan): Promise<{ args: ProofArgs; publicInputs: Hex[] }> {
    const { witness } = await this.noir.execute(plan.inputs);
    const { proof, publicInputs } = await this.backend.generateProof(witness, { verifierTarget: "evm" });
    const pi = publicInputs.map((x) => fieldToHex(BigInt(x)));
    if (pi.join() !== plan.publicInputs.join()) throw new Error("prover public inputs differ from the plan");
    const h = (x: bigint) => fieldToHex(x);
    return {
      publicInputs: pi,
      args: {
        proof: bytesToHex(proof),
        root: h(plan.root),
        postRoot: h(plan.postRoot),
        nullifiers: [h(plan.nullifiers[0]), h(plan.nullifiers[1])],
        commitments: [h(plan.commitments[0]), h(plan.commitments[1])],
      },
    };
  }

  async verify(proof: Hex, publicInputs: Hex[]): Promise<boolean> {
    return this.backend.verifyProof({ proof: hexToBytes(proof), publicInputs }, { verifierTarget: "evm" });
  }

  async destroy(): Promise<void> {
    await this.api.destroy();
  }
}
