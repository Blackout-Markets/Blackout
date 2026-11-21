/**
 * One negative case per circuit constraint (witness generation only, no proving): start from a valid witness, break
 * exactly one relation, and the circuit must refuse. Each case names the assert it targets.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CommitmentTree, initHash, noteCommitment, ownerOf, randomField, type CompiledCircuit } from "@blackout/shielded";
import { Noir } from "@noir-lang/noir_js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  actionHash,
  grantPolicy,
  issueCredential,
  planAuthorization,
  planEligibility,
  planFunding,
  randomSigner,
  signDigest,
  type CircuitPlan,
} from "../src";

type Inputs = Record<string, unknown>;
const noir = (n: string) =>
  new Noir(JSON.parse(readFileSync(resolve(__dirname, `../artifacts/${n}.json`), "utf8")) as CompiledCircuit);
const h = (v: bigint) => `0x${v.toString(16)}`;
const clone = (p: CircuitPlan) => structuredClone(p.inputs) as Inputs;
const asset = 0xb1ac0002n;
const TOO_BIG = h(1n << 128n);

async function refuses(c: Noir, inputs: Inputs, msg?: RegExp) {
  const r = c.execute(inputs as never);
  await (msg ? expect(r).rejects.toThrow(msg) : expect(r).rejects.toThrow());
}

beforeAll(async () => {
  await initHash();
});

describe("funding: every constraint is load-bearing", () => {
  const c = noir("funding");
  const setup = () => {
    const secret = randomField();
    const owner = ownerOf(secret);
    const tree = new CommitmentTree();
    const a = { asset, amount: 100n, owner, blinding: randomField() };
    const b = { asset, amount: 40n, owner, blinding: randomField() };
    tree.insertPair(noteCommitment(asset, a.amount, owner, a.blinding), noteCommitment(asset, b.amount, owner, b.blinding));
    const notes = [
      { note: a, leafIndex: 0, spendSecret: secret },
      { note: b, leafIndex: 1, spendSecret: secret },
    ];
    return planFunding({ tree, asset, context: 1n, threshold: 140n, notes });
  };
  const arr = (i: Inputs, k: string) => i[k] as unknown[];

  it("accepts the valid witness", async () => {
    await expect(c.execute(clone(setup()) as never)).resolves.toBeTruthy();
  });
  it("amount fits 128 bits", async () => {
    const i = clone(setup());
    arr(i, "amount")[0] = TOO_BIG;
    await refuses(c, i);
  });
  it("membership", async () => {
    const i = clone(setup());
    (arr(i, "path")[0] as string[])[0] = h(12345n);
    await refuses(c, i, /membership/);
  });
  it("nullifier", async () => {
    const i = clone(setup());
    arr(i, "nullifiers")[1] = h(7n);
    await refuses(c, i, /nullifier/);
  });
  it("duplicate note", async () => {
    const i = clone(setup());
    for (const k of ["amount", "secret", "blinding", "index", "path", "nullifiers"]) arr(i, k)[1] = arr(i, k)[0];
    i.threshold = h(1n);
    await refuses(c, i, /duplicate note/);
  });
  it("sum >= threshold", async () => {
    const i = clone(setup());
    i.threshold = h(141n);
    await refuses(c, i);
  });
  it("threshold fits 128 bits", async () => {
    const i = clone(setup());
    i.threshold = TOO_BIG;
    await refuses(c, i);
  });
});

describe("authorization: every constraint is load-bearing", () => {
  const c = noir("authorization");
  const policy = { agent: 9n, asset, maxAmount: 10n, expiry: 100n, salt: 1n };
  const act = { asset, amount: 10n, deadline: 100n, context: 2n };
  let grant: ReturnType<typeof grantPolicy> | undefined;
  const valid = () => clone(planAuthorization((grant ??= grantPolicy(randomSigner(), policy)), act));

  it("accepts the valid witness", async () => {
    await expect(c.execute(valid() as never)).resolves.toBeTruthy();
  });
  it("principal key id", async () => {
    const i = valid();
    i.principal = h(5n);
    await refuses(c, i, /principal/);
  });
  it("policy signature (policy fields are signed)", async () => {
    const i = valid();
    i.max_amount = h(11n);
    i.action_hash = h(actionHash({ ...act, amount: 11n }));
    i.amount = h(11n);
    await refuses(c, i, /policy signature/);
  });
  it("action hash", async () => {
    const i = valid();
    i.action_hash = h(3n);
    await refuses(c, i, /action/);
  });
  it("amount <= max_amount", async () => {
    const i = valid();
    i.amount = h(11n);
    i.action_hash = h(actionHash({ ...act, amount: 11n }));
    await refuses(c, i);
  });
  it("deadline <= expiry", async () => {
    const i = valid();
    i.deadline = h(101n);
    i.action_hash = h(actionHash({ ...act, deadline: 101n }));
    await refuses(c, i);
  });
});

describe("eligibility: every constraint is load-bearing", () => {
  const c = noir("eligibility");
  let s = 0n;
  let issued: ReturnType<typeof issueCredential> | undefined;
  const valid = () => {
    if (!issued) {
      s = randomField();
      issued = issueCredential(randomSigner(), { subject: ownerOf(s), credType: 1n, level: 3n, expiry: 99n, salt: 2n });
    }
    return clone(planEligibility(issued, s, { minLevel: 2n, validUntil: 10n, context: 3n }));
  };

  it("accepts the valid witness", async () => {
    await expect(c.execute(valid() as never)).resolves.toBeTruthy();
  });
  it("issuer key id", async () => {
    const i = valid();
    i.issuer = h(5n);
    await refuses(c, i, /issuer/);
  });
  it("subject owns the credential", async () => {
    const i = valid();
    i.subject_secret = h(s + 1n);
    await refuses(c, i, /subject/);
  });
  it("issuer signature (level is signed)", async () => {
    const i = valid();
    i.level = h(9n);
    await refuses(c, i, /signature/);
  });
  it("signature from another key", async () => {
    const i = valid();
    i.sig = Array.from(signDigest(randomSigner(), 1n), String);
    await refuses(c, i, /signature/);
  });
  it("level >= min_level", async () => {
    const i = valid();
    i.min_level = h(4n);
    await refuses(c, i);
  });
  it("expiry >= valid_until", async () => {
    const i = valid();
    i.valid_until = h(100n);
    await refuses(c, i);
  });
});
