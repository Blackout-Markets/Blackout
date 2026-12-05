import { CoordinationRelay } from "@blackout/private-rfq";
import { createApi, type ZkPassConfig } from "@blackout/api";
import { ZKPASS_EVM_ALLOCATOR, type TransgateResult } from "@blackout/proofs";
import { describe, expect, it } from "vitest";
import { Blackout } from "../src";

// Real zkPass TransGate result published in github.com/zkPassOfficial/zkPass-tutorial-examples.
const SCHEMA = "c7eab8b7d7e44b05b41b613fe548edf5";
const RESULT: TransgateResult = {
  taskId: "b16f527b8891454abe684c6a5f06dfb2",
  allocatorAddress: ZKPASS_EVM_ALLOCATOR,
  uHash: "0xa3a5c8c3dd7dfe4abc91433fb9ad3de08344578713070983c905123b7ea91dda",
  publicFieldsHash: "0xc89efdaa54c0f20c7adf612882df0950f5a951637e0307cdcb4c672f298b8bc6",
  recipient: "0xeCD12972E428a8256c9805b708E007882568d7D6",
  validatorAddress: "0xb1C4C1E1Cdd5Cf69E27A3A08C8f51145c2E12C6a",
  allocatorSignature:
    "0x8e789c4c4805d256ec9d332e734888d83dee9126030bd00a52a0d3342c3cc40613f88f8d3145360e5464b908fd82e94814a2f0549a459ac26489e76e1a89bd261b",
  validatorSignature:
    "0x5e47b2237c7208317f36a10039a37f637f33564138458770f87cd1880a45a2580052763accdd97f33a090523fd9220ed31f6ebabbfd51b263635e16fb0a0399a1b",
  publicFields: ["private-source-value-424242"],
};
const CHAIN = 31337;
const REG = "0x00000000000000000000000000000000000000aa" as const;

const zkpass = (deployed: boolean): ZkPassConfig => ({
  appId: "demo-app",
  schemas: [{ schemaId: SCHEMA, label: "zkPass example schema", predicate: "example assertion", use: "any" }],
  deployment: async () =>
    deployed ? { chainId: CHAIN, verifier: REG, registry: REG, condition: REG, allocator: ZKPASS_EVM_ALLOCATOR, conditionListed: false } : undefined,
});

const sdk = (cfg?: ZkPassConfig) =>
  new Blackout({
    baseUrl: "http://x",
    chainId: CHAIN,
    fetch: createApi({ relay: new CoordinationRelay({ chainIds: [CHAIN] }), defaultChainId: CHAIN, chainIds: [CHAIN], markets: () => [], escrow: async () => undefined, client: () => undefined, receipt: async () => ({ ok: false, status: 404, error: "none" }), zkpass: cfg }),
  });

describe("zkPass via SDK -> REST", () => {
  it("verifies the real zkPass result, returns log-safe receipt + register tx, never the source value", async () => {
    const bk = sdk(zkpass(true));
    const binding = `0x${"11".repeat(32)}` as const;
    const r = await bk.proofs.zkpass.verify({ schemaId: SCHEMA, recipient: RESULT.recipient as `0x${string}`, result: RESULT, binding });
    expect(r.receipt.result).toBe(true);
    expect(r.receipt.rawValue).toBeNull();
    expect(r.registerTx?.to).toBe(REG);
    expect(JSON.stringify(r)).not.toContain("424242");
  });

  it("refuses wrong recipient, unknown schema, and tampered results", async () => {
    const bk = sdk(zkpass(true));
    const wrong = await bk.proofs.zkpass.verify({ schemaId: SCHEMA, recipient: "0x000000000000000000000000000000000000bEEF", result: RESULT });
    expect(wrong.receipt.result).toBe(false);
    expect(wrong.reason).toBe("wrong recipient");
    expect(wrong.registerTx).toBeUndefined();
    await expect(bk.proofs.zkpass.verify({ schemaId: "nope", recipient: RESULT.recipient as `0x${string}`, result: RESULT })).rejects.toMatchObject({ status: 404, code: "UNKNOWN_SCHEMA" });
    const t = await bk.proofs.zkpass.verify({ schemaId: SCHEMA, recipient: RESULT.recipient as `0x${string}`, result: { ...RESULT, uHash: `0x${"00".repeat(32)}` } });
    expect(t.reason).toBe("validator signature");
  });

  it("prepare returns the real TransGate launch args when ready, and the missing owner action when not", async () => {
    const who = RESULT.recipient as `0x${string}`;
    const p = await sdk(zkpass(true)).proofs.zkpass.prepare({ schemaId: SCHEMA, subject: who, maxAgeSeconds: 600 });
    expect(p.ready).toBe(true);
    expect(p.launch?.args).toEqual({ appId: "demo-app", schemaId: SCHEMA, recipient: who });
    expect(p.condition?.module).toBe(REG);
    expect(p.requirement).toMatchObject({ subject: who, maxAgeSeconds: 600, oneTimeUse: true });

    const q = await sdk({ ...zkpass(true), appId: undefined }).proofs.zkpass.prepare({ schemaId: SCHEMA, subject: who });
    expect(q.ready).toBe(false);
    expect(q.launch).toBeNull();
    expect(q.missing).toHaveLength(1);

    await expect(sdk(zkpass(true)).proofs.zkpass.prepare({ schemaId: "nope", subject: who })).rejects.toMatchObject({ status: 404, code: "UNKNOWN_SCHEMA" });
    await expect(sdk(zkpass(true)).proofs.zkpass.prepare({ schemaId: SCHEMA, subject: "nope" as `0x${string}` })).rejects.toMatchObject({ status: 400 });
  });

  it("settlement proof-requirements bind the request to the settlement id", async () => {
    const who = RESULT.recipient as `0x${string}`;
    const id = `0x${"22".repeat(32)}` as `0x${string}`;
    const p = await sdk(zkpass(true)).settlement.proofRequirements.prepare(id, { schemaId: SCHEMA, subject: who });
    expect(p.requirement.binding).toBe(id);
    expect(p.verify.body).toMatchObject({ binding: id });
  });

  it("agent proof-policy reports the gate status without exposing proof state", async () => {
    const r = await sdk(zkpass(true)).agents.proofPolicy(RESULT.recipient as `0x${string}`, "0x00000000000000000000000000000000000000ac");
    expect(r.gate).toBe("LIVE");
    expect(r.requirement).toBeNull();
  });

  it("status is honest: nothing deployed -> PLANNED, not configured -> no providers", async () => {
    const p = await sdk(zkpass(false)).proofs.providers();
    const m = (p.providers[0] as { modules: Record<string, string> }).modules;
    expect(m.onchainVerifier).toBe("PLANNED");
    expect(m.proofGatedSettlement).toBe("PLANNED");
    const deployed = (await sdk(zkpass(true)).proofs.providers()).providers[0] as { modules: Record<string, string> };
    expect(deployed.modules.proofGatedSettlement).toBe("PENDING ALLOW-LIST");
    expect((await sdk().proofs.providers()).providers).toEqual([]);
    expect((await sdk(zkpass(true)).proofs.schemas()).schemas).toHaveLength(1);
  });
});
