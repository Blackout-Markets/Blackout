import { decodeAbiParameters, getAddress, stringToHex, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { AgreementError, availableTemplates, compileCondition, hashAgreement, prepareAgreement, prepareVesting, TEMPLATES, type AgreementContracts } from "../src/agreements";

const A = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const C: AgreementContracts = { engine: A(1), factory: A(2), time: A(3), deadline: A(4), settlement: A(5), attestation: A(6), composite: A(7), objection: A(8), priceTrigger: A(0x10) };
const NOW = 1_800_000_000;
const SALT = `0x${"11".repeat(32)}` as Hex;
const base = { payer: A(0xa), payee: A(0xb), asset: A(0xc), amount: "1000", deadline: NOW + 3600 };

describe("performance bond and vesting", () => {
  it("performance_bond = after dueAt AND arbiter confirms; dueAt before the deadline, arbiter not the payer", async () => {
    const r = await prepareAgreement({ ...base, template: "performance_bond", params: { arbiter: A(0xd), dueAt: NOW + 600 } }, C, 46630, NOW, undefined, SALT);
    expect(r.conditions).toEqual([
      { type: "time_after", at: NOW + 600 },
      { type: "attest", by: A(0xd) },
    ]);
    for (const params of [{ arbiter: A(0xd), dueAt: NOW + 3600 }, { arbiter: A(0xa), dueAt: NOW + 600 }, { arbiter: "nope", dueAt: NOW + 600 }])
      await expect(prepareAgreement({ ...base, template: "performance_bond", params }, C, 46630, NOW, undefined, SALT)).rejects.toBeInstanceOf(AgreementError);
  });

  it("vesting splits into time-locked tranches with one approve of the total", async () => {
    const v = await prepareVesting({ payer: A(0xa), payee: A(0xb), asset: A(0xc), amount: "1000", firstUnlock: NOW + 100, tranches: 3, interval: 1000 }, C, 46630, NOW, undefined, SALT);
    expect(v.tranches.map((t) => [t.unlockAt, t.amount, t.agreement.deadline])).toEqual([
      [NOW + 100, "333", NOW + 100 + 30 * 86400],
      [NOW + 1100, "333", NOW + 1100 + 30 * 86400],
      [NOW + 2100, "334", NOW + 2100 + 30 * 86400],
    ]);
    expect(v.steps.map((s) => s.to)).toEqual([A(0xc), C.engine, C.engine, C.engine]);
    expect(new Set(v.tranches.map((t) => t.agreement.salt)).size).toBe(3);
    expect(v.tranches.every((t) => t.termsHash === hashAgreement(t.agreement))).toBe(true);
    const bad = { payer: A(0xa), payee: A(0xb), asset: A(0xc), amount: "1000", firstUnlock: NOW + 100, tranches: 3, interval: 1000 };
    for (const x of [{ tranches: 0 }, { tranches: 25 }, { interval: 10 }, { firstUnlock: NOW - 1 }, { amount: "2" }, { claimWindow: 60 }])
      await expect(prepareVesting({ ...bad, ...x }, C, 46630, NOW, undefined, SALT)).rejects.toBeInstanceOf(AgreementError);
  });
});

describe("agreement templates", () => {
  it("every template compiles with valid params and produces approve + create", async () => {
    const params: Record<string, Record<string, unknown>> = {
      arbiter_escrow: { arbiter: A(0xd) },
      delivery_vs_payment: {},
      milestone: { attestor: A(0xd), notBefore: NOW + 60 },
      panel: { arbiters: [A(0xd), A(0xe), A(0xf)], k: 2 },
      payer_or_arbiter: { arbiter: A(0xd) },
      after_deal: { settlementId: `0x${"ab".repeat(32)}` },
      time_lock: { unlockAt: NOW + 60 },
      optimistic: { objector: A(0xa), windowEnds: NOW + 600 },
      price_trigger: { feed: A(0xf), direction: 1, threshold: "30000000000", maxAge: 600 },
      performance_bond: { arbiter: A(0xd), dueAt: NOW + 600 },
    };
    for (const t of TEMPLATES) {
      const r = await prepareAgreement({ ...base, template: t.id, params: params[t.id] }, C, 46630, NOW, undefined, SALT);
      expect(r.steps.map((s) => s.to)).toEqual([base.asset, C.engine]);
      expect(r.termsHash).toBe(hashAgreement(r.agreement));
      expect(r.agreement.conditions.length).toBeGreaterThan(0);
    }
  });

  it("panel compiles to one CompositeCondition THRESHOLD node of attest leaves", async () => {
    const r = await prepareAgreement({ ...base, template: "panel", params: { arbiters: [A(0xd), A(0xe), A(0xf)], k: 2 } }, C, 46630, NOW, undefined, SALT);
    expect(r.agreement.conditions).toHaveLength(1);
    const node = r.agreement.conditions[0]!;
    expect(node.module).toBe(C.composite);
    const [op, k, kids] = decodeAbiParameters(
      [{ type: "uint8" }, { type: "uint8" }, { type: "tuple[]", components: [{ name: "module", type: "address" }, { name: "params", type: "bytes" }] }],
      node.params,
    );
    expect([op, k, kids.length]).toEqual([2, 2, 3]);
    expect(kids.every((x) => x.module === C.attestation)).toBe(true);
  });

  it("delivery_vs_payment binds the attestation to the payer, not a caller-supplied address", async () => {
    const r = await prepareAgreement({ ...base, template: "delivery_vs_payment", params: { payer: A(0x99) } }, C, 46630, NOW, undefined, SALT);
    const [by] = decodeAbiParameters([{ type: "address" }], r.agreement.conditions[0]!.params);
    expect(by).toBe(base.payer);
  });

  it("optimistic encodes (objector, windowEnds) for ObjectionCondition and is hidden where it is not deployed", async () => {
    const r = await prepareAgreement({ ...base, template: "optimistic", params: { objector: A(0xa), windowEnds: NOW + 600 } }, C, 46630, NOW, undefined, SALT);
    expect(r.agreement.conditions[0]!.module).toBe(C.objection);
    const [by, nb] = decodeAbiParameters([{ type: "address" }, { type: "uint64" }], r.agreement.conditions[0]!.params);
    expect([by, nb]).toEqual([A(0xa), BigInt(NOW + 600)]);
    const { objection: _o, ...old } = C;
    expect(availableTemplates(old).map((t) => t.id)).not.toContain("optimistic");
    expect(availableTemplates(C)).toHaveLength(TEMPLATES.length);
  });

  it("price_trigger encodes (feed, direction, threshold, maxAge, createdAt) and validates its params", async () => {
    const r = await prepareAgreement({ ...base, template: "price_trigger", params: { feed: A(0xf), direction: 1, threshold: "30000000000" } }, C, 46630, NOW, undefined, SALT);
    expect(r.agreement.conditions[0]!.module).toBe(C.priceTrigger);
    const v = decodeAbiParameters([{ type: "address" }, { type: "uint8" }, { type: "int256" }, { type: "uint32" }, { type: "uint64" }], r.agreement.conditions[0]!.params);
    expect(v).toEqual([A(0xf), 1, 30000000000n, 3600, BigInt(NOW)]);
    expect(r.steps[1]!.summary).toContain("<= 30000000000");
    for (const params of [{ feed: A(0xf), direction: 2, threshold: "1" }, { feed: A(0xf), threshold: "0" }, { feed: A(0xf), threshold: "1", maxAge: 10 }, { feed: "x", threshold: "1" }])
      await expect(prepareAgreement({ ...base, template: "price_trigger", params }, C, 46630, NOW, undefined, SALT)).rejects.toBeInstanceOf(AgreementError);
    const { priceTrigger: _p, ...old } = C;
    expect(availableTemplates(old).map((t) => t.id)).not.toContain("price_trigger");
  });

  it("rejects bad inputs with AgreementError", async () => {
    const bad = (x: object) => expect(prepareAgreement({ ...base, ...x } as never, C, 46630, NOW, undefined, SALT)).rejects.toBeInstanceOf(AgreementError);
    await bad({ template: "nope" });
    await bad({ template: "panel", params: { arbiters: [A(0xd), A(0xd)], k: 1 } });
    await bad({ template: "panel", params: { arbiters: [A(0xd), A(0xe)], k: 3 } });
    await bad({ template: "arbiter_escrow", params: { arbiter: "0x12" } });
    await bad({ template: "time_lock", params: { unlockAt: -1 } });
    await bad({ template: "arbiter_escrow", params: { arbiter: A(0xd) }, payee: base.payer });
    await bad({ template: "arbiter_escrow", params: { arbiter: A(0xd) }, amount: "0" });
    await bad({ template: "arbiter_escrow", params: { arbiter: A(0xd) }, deadline: NOW + 10 });
    await bad({});
  });

  it("refuses a module that is not deployed and caps nesting", () => {
    expect(() => compileCondition({ type: "attest", by: A(1) }, { engine: A(1), factory: A(2) })).toThrow(AgreementError);
    let deep: Parameters<typeof compileCondition>[0] = { type: "attest", by: A(1) };
    for (let i = 0; i < 5; i++) deep = { type: "all", of: [deep] };
    expect(() => compileCondition(deep, C)).toThrow(/4 levels/);
  });

  it("hashAgreement matches the engine vector (cast keccak of abi.encode)", () => {    const a = { payer: A(0xa), payee: A(0xb), asset: A(0xc), amount: "1000", deadline: NOW + 3600, salt: SALT, conditions: [{ module: A(6), params: `0x${"00".repeat(12)}${"0d".padStart(40, "0")}` as Hex }] };
    // cast keccak $(cast abi-encode "f((address,address,address,uint256,uint64,bytes32,(address,bytes)[]))" ...) == engine.hashAgreement on anvil
    expect(hashAgreement(a)).toBe("0xfc5545b377ef88b3e26ade658bfd7d01b765316d2f217fce8385bbe5db2b6db3");
    expect(hashAgreement({ ...a, amount: "1001" })).not.toBe(hashAgreement(a));
  });
});

describe("zkPass private proof condition", () => {
  const CZ: AgreementContracts = { ...C, zkpass: A(0x11) };
  const spec = { type: "zkpass" as const, schemaId: "proof-of-assets", subject: A(0xa), maxAge: 3600 };

  it("encodes (schemaId, subject, maxAge) for ZkPassProofCondition", () => {
    const node = compileCondition(spec, CZ);
    expect(node.module).toBe(CZ.zkpass);
    const [schema, subject, maxAge] = decodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint64" }], node.params);
    expect(schema).toBe(stringToHex(spec.schemaId, { size: 32 }));
    expect(subject).toBe(spec.subject);
    expect(maxAge).toBe(3600n);
  });

  it("is refused without the module and validates its inputs", () => {
    expect(() => compileCondition(spec, C)).toThrow(AgreementError);
    for (const bad of [
      { ...spec, schemaId: "" },
      { ...spec, schemaId: "x".repeat(33) },
      { ...spec, subject: "nope" as Address },
      { ...spec, maxAge: -1 },
      { ...spec, maxAge: 31 * 86400 },
    ])
      expect(() => compileCondition(bad, CZ)).toThrow(AgreementError);
  });

  it("appends after the template conditions via extraConditions", async () => {
    const r = await prepareAgreement(
      { ...base, template: "time_lock", params: { unlockAt: NOW + 600 }, extraConditions: [spec] },
      CZ,
      46630,
      NOW,
      undefined,
      SALT,
    );
    expect(r.conditions.map((c) => c.type)).toEqual(["time_after", "zkpass"]);
    expect(r.agreement.conditions).toHaveLength(2);
    expect(r.agreement.conditions[1]!.module).toBe(CZ.zkpass);
    expect(r.steps[1]!.summary).toContain("zkPass proof-of-assets");
  });

  it("caps the combined condition list at 16", async () => {
    const many = Array.from({ length: 17 }, () => spec);
    await expect(prepareAgreement({ ...base, template: "time_lock", params: { unlockAt: NOW + 600 }, extraConditions: many }, CZ, 46630, NOW, undefined, SALT)).rejects.toBeInstanceOf(AgreementError);
  });
});
