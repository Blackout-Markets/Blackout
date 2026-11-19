import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CompiledCircuit } from "@noir-lang/noir_js";
import { getAddress, pad, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addressOf,
  checkDisclosure,
  CommitmentTree,
  commitmentOf,
  decodeAddress,
  decryptNote,
  discloseNote,
  emptySubtrees,
  encodeAddress,
  encryptNote,
  fieldToHex,
  hashPair,
  initHash,
  newNote,
  planTransact,
  poseidon2,
  randomShieldedKeys,
  SHIELDED_VAULT_ABI,
  ShieldedWallet,
  shieldedKeysFromSignature,
  TransactProver,
  TREE_DEPTH,
} from "../src";

const circuit = JSON.parse(readFileSync(resolve(__dirname, "../artifacts/transact.json"), "utf8")) as CompiledCircuit;
const vaultSource = readFileSync(resolve(__dirname, "../../../contracts/src/shielded/ShieldedVault.sol"), "utf8");
const TOKEN = getAddress(pad("0xb1ac0002", { size: 20 }));
const VAULT = getAddress(pad("0xb1ac0001", { size: 20 }));
const common = { token: TOKEN, chainId: 31337, vault: VAULT };
const asset = BigInt(TOKEN);

let prover: TransactProver;
beforeAll(async () => {
  await initHash();
  prover = await TransactProver.create(circuit);
}, 60_000);
afterAll(() => prover?.destroy());

describe("vectors shared with Noir and Solidity", () => {
  it("Poseidon2 matches the Noir library", () => {
    // noir-lang/poseidon v0.4.0: Poseidon2::hash([7, 1], 2)
    expect(fieldToHex(poseidon2([7n, 1n]))).toBe("0x01d9fd4908432e67aac2bce34c368ffb4cc8b3954afc3e0283d9071114ddc8a8");
  });

  it("empty root matches ShieldedVault.EMPTY_ROOT and the circuit", () => {
    const root = fieldToHex(emptySubtrees()[TREE_DEPTH]!);
    expect(root).toBe("0x1c8c3ca0b3a3d75850fcd4dc7bf1e3445cd0cfff3ca510630fd90b47e8a24755");
    expect(vaultSource).toContain(`EMPTY_ROOT = ${root}`);
    expect(new CommitmentTree().root()).toBe(emptySubtrees()[TREE_DEPTH]);
  });

  it("ABI is in sync with the contract", () => {
    expect(SHIELDED_VAULT_ABI.some((x) => x.type === "function" && x.name === "transact")).toBe(true);
  });
});

describe("tree", () => {
  it("paths recompute the root", () => {
    const t = new CommitmentTree();
    for (let i = 0; i < 3; i++) t.insertPair(BigInt(10 + 2 * i), BigInt(11 + 2 * i));
    const root = t.root();
    for (const leaf of [0, 3, 5]) {
      let cur = t.leaves[leaf]!;
      t.path(leaf).forEach((sib, lvl) => (cur = (leaf >> lvl) & 1 ? hashPair(sib, cur) : hashPair(cur, sib)));
      expect(cur).toBe(root);
    }
    const { pairIndex, path } = t.insertPath();
    expect(pairIndex).toBe(3);
    expect(path).toHaveLength(TREE_DEPTH - 1);
  });
});

describe("keys and notes", () => {
  it("derivation is deterministic per wallet and separated per wallet", () => {
    const sig = `0x${"ab".repeat(65)}` as Hex;
    const a = shieldedKeysFromSignature(sig, "0x1111111111111111111111111111111111111111");
    const b = shieldedKeysFromSignature(sig, "0x1111111111111111111111111111111111111111");
    const c = shieldedKeysFromSignature(sig, "0x2222222222222222222222222222222222222222");
    expect(a.owner).toBe(b.owner);
    expect(a.viewing.publicKey).toBe(b.viewing.publicKey);
    expect(c.owner).not.toBe(a.owner);
  });

  it("shielded address round-trips and holds no secret", () => {
    const k = randomShieldedKeys();
    const enc = encodeAddress(addressOf(k));
    expect(decodeAddress(enc)).toEqual(addressOf(k));
    expect(enc).not.toContain(k.spendSecret.toString(16));
  });

  it("note ciphertext opens only for the recipient and only against its commitment", () => {
    const alice = randomShieldedKeys();
    const eve = randomShieldedKeys();
    const n = newNote(addressOf(alice), asset, 123n);
    const ct = encryptNote(n, alice.viewing.publicKey);
    expect((ct.length - 2) / 2).toBe(168);
    expect(decryptNote(alice, ct, commitmentOf(n))).toEqual(n);
    expect(decryptNote(eve, ct, commitmentOf(n))).toBeNull();
    expect(decryptNote(alice, ct, commitmentOf(n) + 1n)).toBeNull();
  });

  it("disclosure opens one note and is checkable", () => {
    const k = randomShieldedKeys();
    const d = discloseNote(newNote(addressOf(k), asset, 5n), 7, 31337, VAULT);
    expect(checkDisclosure(d)).toBe(true);
    expect(checkDisclosure({ ...d, amount: "6" })).toBe(false);
    expect(JSON.stringify(d)).not.toContain(k.spendSecret.toString(16));
  });
});

describe("prover", () => {
  it("proves and verifies a deposit", async () => {
    const k = randomShieldedKeys();
    const plan = planTransact({
      ...common,
      keys: k,
      tree: new CommitmentTree(),
      inputs: [],
      outputs: [{ to: addressOf(k), amount: 9n }],
      extAmount: 9n,
    });
    const { args, publicInputs } = await prover.prove(plan);
    expect(await prover.verify(args.proof, publicInputs)).toBe(true);
    const bad = [...publicInputs];
    bad[4] = fieldToHex(10n); // claim a bigger deposit
    expect(await prover.verify(args.proof, bad)).toBe(false);
  }, 60_000);

  it("rejects value creation before proving", () => {
    const k = randomShieldedKeys();
    expect(() =>
      planTransact({
        ...common,
        keys: k,
        tree: new CommitmentTree(),
        inputs: [],
        outputs: [{ to: addressOf(k), amount: 10n }],
        extAmount: 9n,
      }),
    ).toThrow(/value mismatch/);
  });

  it("cannot prove membership of a note that is not in the tree", async () => {
    const k = randomShieldedKeys();
    const tree = new CommitmentTree();
    tree.insertPair(1n, 2n);
    const ghost = { note: newNote(addressOf(k), asset, 50n), leafIndex: 0 };
    const plan = planTransact({
      ...common,
      keys: k,
      tree,
      inputs: [ghost],
      outputs: [{ to: addressOf(k), amount: 50n }],
      extAmount: 0n,
    });
    await expect(prover.prove(plan)).rejects.toThrow(/membership/);
  }, 60_000);

  it("cannot spend someone else's note", async () => {
    const alice = randomShieldedKeys();
    const mallory = randomShieldedKeys();
    const tree = new CommitmentTree();
    const n = newNote(addressOf(alice), asset, 50n);
    tree.insertPair(commitmentOf(n), 0n);
    // Mallory claims the note as hers: the commitment she computes is not in the tree.
    const plan = planTransact({
      ...common,
      keys: mallory,
      tree,
      inputs: [{ note: { ...n, owner: mallory.owner }, leafIndex: 0 }],
      outputs: [{ to: addressOf(mallory), amount: 50n }],
      extAmount: 0n,
    });
    await expect(prover.prove(plan)).rejects.toThrow(/membership/);
  }, 60_000);

  it("cannot mint a note of one asset by depositing another", async () => {
    const k = randomShieldedKeys();
    const plan = planTransact({
      ...common,
      keys: k,
      tree: new CommitmentTree(),
      inputs: [],
      outputs: [{ to: addressOf(k), amount: 9n }],
      extAmount: 9n,
    });
    (plan.inputs as Record<string, unknown>).public_asset = fieldToHex(asset + 1n);
    await expect(prover.prove(plan)).rejects.toThrow(/asset/);
  }, 60_000);
});

describe("wallet", () => {
  it("finds its notes, tracks spends, and restores from an encrypted backup", async () => {
    const alice = randomShieldedKeys();
    const bob = randomShieldedKeys();
    const w = new ShieldedWallet(alice);
    const n1 = newNote(addressOf(alice), asset, 70n);
    const n2 = newNote(addressOf(bob), asset, 30n);
    w.ingestCommitments([
      { index: 0, commitment: fieldToHex(commitmentOf(n1)), encryptedOutput: encryptNote(n1, alice.viewing.publicKey) },
      { index: 1, commitment: fieldToHex(commitmentOf(n2)), encryptedOutput: encryptNote(n2, bob.viewing.publicKey) },
    ]);
    expect(w.balance(asset)).toBe(70n);
    const [mine] = w.unspent(asset);
    expect(w.select(asset, 60n)).toHaveLength(1);
    expect(() => w.select(asset, 71n)).toThrow();

    const backup = w.exportEncrypted();
    const restored = new ShieldedWallet(alice);
    expect(restored.importEncrypted(backup)).toBe(1);
    expect(restored.balance(asset)).toBe(70n);
    expect(() => new ShieldedWallet(bob).importEncrypted(backup)).toThrow();

    w.ingestNullifiers([fieldToHex(mine!.nullifier)]);
    expect(w.balance(asset)).toBe(0n);
  });
});
