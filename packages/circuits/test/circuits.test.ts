import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CommitmentTree, initHash, noteCommitment, ownerOf, randomField, type CompiledCircuit } from "@blackout/shielded";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak256, stringToHex } from "viem";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CircuitProver,
  contextOf,
  credentialHash,
  credentialType,
  DOM_ACTION,
  DOM_CREDENTIAL,
  DOM_KEY,
  DOM_LIMIT,
  DOM_POLICY,
  limitCommitment,
  grantPolicy,
  issueCredential,
  planAuthorization,
  planEligibility,
  planFunding,
  planPriceLimit,
  randomSigner,
  signDigest,
} from "../src";

const load = (n: string) =>
  JSON.parse(readFileSync(resolve(__dirname, `../artifacts/${n}.json`), "utf8")) as CompiledCircuit;
const lib = readFileSync(resolve(__dirname, "../../../circuits/lib/src/lib.nr"), "utf8");
const asset = 0xb1ac0002n;
const U = 10n ** 6n;

beforeAll(async () => {
  await initHash();
});

describe("domain separators match circuits/lib", () => {
  it.each([
    ["DOM_POLICY", DOM_POLICY],
    ["DOM_ACTION", DOM_ACTION],
    ["DOM_CREDENTIAL", DOM_CREDENTIAL],
    ["DOM_KEY", DOM_KEY],
    ["DOM_LIMIT", DOM_LIMIT],
  ])("%s", (name, v) => {
    expect(lib).toContain(`pub global ${name}: Field = ${v};`);
  });
});

describe("signatures", () => {
  it("are low-s ECDSA over the raw 32-byte digest", () => {
    const k = randomSigner();
    const d = credentialHash({ subject: 1n, credType: 2n, level: 3n, expiry: 4n, salt: 5n });
    const sig = signDigest(k, d);
    expect(sig.length).toBe(64);
    const digest = new Uint8Array(Buffer.from(d.toString(16).padStart(64, "0"), "hex"));
    expect(secp256k1.verify(sig, digest, secp256k1.getPublicKey(k.secretKey), { prehash: false, lowS: true })).toBe(true);
  });
});

function fundingSetup() {
  const secret = randomField();
  const owner = ownerOf(secret);
  const tree = new CommitmentTree();
  const a = { asset, amount: 100n * U, owner, blinding: randomField() };
  const b = { asset, amount: 40n * U, owner, blinding: randomField() };
  tree.insertPair(noteCommitment(a.asset, a.amount, a.owner, a.blinding), noteCommitment(b.asset, b.amount, b.owner, b.blinding));
  const notes = [
    { note: a, leafIndex: 0, spendSecret: secret },
    { note: b, leafIndex: 1, spendSecret: secret },
  ];
  return { tree, notes, secret };
}

describe("planners refuse false statements before proving", () => {
  it("funding", () => {
    const { tree, notes } = fundingSetup();
    const base = { tree, asset, context: 1n, notes };
    expect(() => planFunding({ ...base, threshold: 141n * U })).toThrow("insufficient");
    expect(() => planFunding({ ...base, threshold: 1n, notes: [notes[0]!, notes[0]!] })).toThrow("duplicate");
    expect(() => planFunding({ ...base, threshold: 1n, notes: [{ ...notes[0]!, spendSecret: 7n }] })).toThrow("own");
    expect(planFunding({ ...base, threshold: 140n * U }).publicInputs).toHaveLength(6);
    expect(planFunding({ ...base, threshold: 1n, notes: [notes[0]!] }).nullifiers[1]).toBe(0n);
  });

  it("authorization", () => {
    const g = grantPolicy(randomSigner(), { agent: 9n, asset, maxAmount: 10n, expiry: 100n, salt: 1n });
    const act = { asset, amount: 10n, deadline: 100n, context: 2n };
    expect(planAuthorization(g, act).publicInputs).toHaveLength(3);
    expect(() => planAuthorization(g, { ...act, amount: 11n })).toThrow("limit");
    expect(() => planAuthorization(g, { ...act, deadline: 101n })).toThrow("expiry");
    expect(() => planAuthorization(g, { ...act, asset: 1n })).toThrow("asset");
  });

  it("eligibility", () => {
    const s = randomField();
    const issued = issueCredential(randomSigner(), {
      subject: ownerOf(s),
      credType: credentialType("t"),
      level: 2n,
      expiry: 50n,
      salt: 1n,
    });
    expect(() => planEligibility(issued, s, { minLevel: 3n, validUntil: 1n, context: 0n })).toThrow("level");
    expect(() => planEligibility(issued, s, { minLevel: 1n, validUntil: 51n, context: 0n })).toThrow("expires");
    expect(() => planEligibility(issued, s + 1n, { minLevel: 1n, validUntil: 1n, context: 0n })).toThrow("subject");
  });

  it("price limit", () => {
    const buy = { side: 0 as const, limit: 190n, context: 1n, salt: 2n };
    expect(planPriceLimit(buy, 190n).publicInputs).toHaveLength(4);
    expect(() => planPriceLimit(buy, 191n)).toThrow("satisfy");
    expect(() => planPriceLimit({ ...buy, side: 1 }, 189n)).toThrow("satisfy");
    // side and context are inside the commitment
    expect(limitCommitment({ ...buy, side: 1 })).not.toBe(limitCommitment(buy));
    expect(limitCommitment({ ...buy, context: 9n })).not.toBe(limitCommitment(buy));
  });

  it("context ids fit the field", () => {
    expect(contextOf(keccak256(stringToHex("x")))).toBeLessThan(2n ** 254n);
  });
});

describe("real proofs (UltraHonk, EVM target)", () => {
  it("funding: proves >= threshold and rejects a forged witness", async () => {
    const { tree, notes } = fundingSetup();
    const p = await CircuitProver.create(load("funding"));
    try {
      const plan = planFunding({ tree, asset, threshold: 120n * U, context: 5n, notes });
      const r = await p.prove(plan);
      expect(await p.verify(r.proof, r.publicInputs)).toBe(true);
      // Witness that claims more than the notes hold: the circuit itself must refuse.
      const forged = { ...plan, inputs: { ...plan.inputs, threshold: `0x${(141n * U).toString(16)}` } };
      await expect(p.prove(forged)).rejects.toThrow();
    } finally {
      await p.destroy();
    }
  }, 60_000);

  it("authorization and eligibility: a signature from another key fails in-circuit", async () => {
    const s = randomField();
    const issuer = randomSigner();
    const issued = issueCredential(issuer, { subject: ownerOf(s), credType: 1n, level: 3n, expiry: 99n, salt: 2n });
    const plan = planEligibility(issued, s, { minLevel: 2n, validUntil: 10n, context: 3n });
    const p = await CircuitProver.create(load("eligibility"));
    try {
      const r = await p.prove(plan);
      expect(await p.verify(r.proof, r.publicInputs)).toBe(true);
      const bad = signDigest(randomSigner(), credentialHash(issued.credential));
      await expect(p.prove({ ...plan, inputs: { ...plan.inputs, sig: Array.from(bad, String) } })).rejects.toThrow();
    } finally {
      await p.destroy();
    }

    const a = await CircuitProver.create(load("authorization"));
    try {
      const g = grantPolicy(randomSigner(), { agent: 9n, asset, maxAmount: 10n, expiry: 100n, salt: 1n });
      const r = await a.prove(planAuthorization(g, { asset, amount: 10n, deadline: 100n, context: 2n }));
      expect(await a.verify(r.proof, r.publicInputs)).toBe(true);
    } finally {
      await a.destroy();
    }
  }, 60_000);

  it("price limit: proves price <= hidden limit, the circuit refuses a price above it", async () => {
    const l = { side: 0 as const, limit: 190n * 10n ** 8n, context: 4n, salt: randomField() };
    const plan = planPriceLimit(l, 185n * 10n ** 8n);
    const p = await CircuitProver.create(load("price_limit"));
    try {
      const r = await p.prove(plan);
      expect(await p.verify(r.proof, r.publicInputs)).toBe(true);
      expect(r.publicInputs.join()).not.toContain((190n * 10n ** 8n).toString(16)); // limit is not public
      const above = { ...plan, inputs: { ...plan.inputs, price: `0x${(191n * 10n ** 8n).toString(16)}` } };
      await expect(p.prove(above)).rejects.toThrow();
      const flipped = { ...plan, inputs: { ...plan.inputs, side: "0x01" } }; // sell side with a buy commitment
      await expect(p.prove(flipped)).rejects.toThrow();
    } finally {
      await p.destroy();
    }
  }, 60_000);
});
