/**
 * One negative case per transact constraint (witness generation only): break exactly one relation of a valid
 * spend and the circuit must refuse with that assert's message.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Noir, type CompiledCircuit } from "@noir-lang/noir_js";
import { getAddress, pad } from "viem";
import { beforeAll, describe, expect, it } from "vitest";
import { addressOf, CommitmentTree, commitmentOf, fieldToHex, initHash, newNote, planTransact, randomShieldedKeys } from "../src";

const c = new Noir(JSON.parse(readFileSync(resolve(__dirname, "../artifacts/transact.json"), "utf8")) as CompiledCircuit);
const TOKEN = getAddress(pad("0xb1ac0002", { size: 20 }));
const VAULT = getAddress(pad("0xb1ac0001", { size: 20 }));
type Inputs = Record<string, unknown>;
const TOO_BIG = fieldToHex(1n << 128n);

function valid(): Inputs {
  const k = randomShieldedKeys();
  const tree = new CommitmentTree();
  const n = newNote(addressOf(k), BigInt(TOKEN), 50n);
  tree.insertPair(commitmentOf(n), 0n);
  const plan = planTransact({
    token: TOKEN,
    chainId: 31337,
    vault: VAULT,
    keys: k,
    tree,
    inputs: [{ note: n, leafIndex: 0 }],
    outputs: [{ to: addressOf(k), amount: 50n }],
    extAmount: 0n,
  });
  return structuredClone(plan.inputs) as Inputs;
}
const arr = (i: Inputs, k: string) => i[k] as unknown[];
const refuses = (i: Inputs, msg?: RegExp) =>
  msg ? expect(c.execute(i as never)).rejects.toThrow(msg) : expect(c.execute(i as never)).rejects.toThrow();

beforeAll(async () => {
  await initHash();
});

describe("transact: every constraint is load-bearing", () => {
  it("accepts the valid witness", async () => {
    await expect(c.execute(valid() as never)).resolves.toBeTruthy();
  });
  it("input amount fits 128 bits", async () => {
    const i = valid();
    arr(i, "in_amount")[0] = TOO_BIG;
    await refuses(i);
  });
  it("nullifier", async () => {
    const i = valid();
    arr(i, "nullifiers")[0] = fieldToHex(7n);
    await refuses(i, /nullifier/);
  });
  it("membership", async () => {
    const i = valid();
    (arr(i, "in_path")[0] as string[])[0] = fieldToHex(12345n);
    await refuses(i, /membership/);
  });
  it("duplicate nullifier", async () => {
    const i = valid();
    for (const k of ["in_amount", "in_secret", "in_blinding", "in_index", "in_path", "nullifiers"]) arr(i, k)[1] = arr(i, k)[0];
    await refuses(i, /duplicate nullifier/);
  });
  it("output amount fits 128 bits", async () => {
    const i = valid();
    arr(i, "out_amount")[0] = TOO_BIG;
    await refuses(i);
  });
  it("output commitment", async () => {
    const i = valid();
    arr(i, "out_commitments")[0] = fieldToHex(9n);
    await refuses(i, /output commitment/);
  });
  it("value conservation", async () => {
    const i = valid();
    i.public_amount = fieldToHex(1n);
    await refuses(i, /value/);
  });
  it("asset pinned when value moves", async () => {
    const k = randomShieldedKeys();
    const plan = planTransact({
      token: TOKEN,
      chainId: 31337,
      vault: VAULT,
      keys: k,
      tree: new CommitmentTree(),
      inputs: [],
      outputs: [{ to: addressOf(k), amount: 9n }],
      extAmount: 9n,
    });
    const i = structuredClone(plan.inputs) as Inputs;
    await expect(c.execute(i as never)).resolves.toBeTruthy();
    i.public_asset = fieldToHex(BigInt(TOKEN) + 1n);
    await refuses(i, /asset/);
  });
  it("pre root", async () => {
    const i = valid();
    i.pre_root = fieldToHex(3n);
    await refuses(i, /pre root/);
  });
  it("post root", async () => {
    const i = valid();
    i.post_root = fieldToHex(3n);
    await refuses(i, /post root/);
  });
});
