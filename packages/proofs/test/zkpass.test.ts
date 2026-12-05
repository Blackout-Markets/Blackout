import { privateKeyToAccount } from "viem/accounts";
import { encodeAbiParameters, keccak256, stringToHex, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { ZKPASS_EVM_ALLOCATOR, freshness, idToBytes32, logSafe, normalize, toProofStruct, verifyZkPass, type TransgateResult } from "../src/zkpass";

// Real zkPass result from github.com/zkPassOfficial/zkPass-tutorial-examples (contracts/test/ProofVerifier.js).
const REAL_SCHEMA = "c7eab8b7d7e44b05b41b613fe548edf5";
const REAL: TransgateResult = {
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
};
const req = (recipient = REAL.recipient!) => ({ schemaId: REAL_SCHEMA, label: "demo", predicate: "schema predicate", recipient: recipient as Hex });

describe("zkPass adapter", () => {
  it("encodes ids exactly like TransGate (web3 stringToHex, right-padded)", () => {
    expect(idToBytes32(REAL.taskId)).toBe(stringToHex(REAL.taskId));
    expect(() => idToBytes32("x".repeat(33))).toThrow();
  });

  it("verifies the real zkPass result against the real allocator", async () => {
    expect(await verifyZkPass(toProofStruct(REAL_SCHEMA, REAL))).toEqual({ ok: true });
    const { receipt } = await normalize(req(), REAL, { now: 1 });
    expect(receipt.status).toBe("VALID");
    expect(receipt.subject).toBe(REAL.recipient);
  });

  it("rejects tampering, wrong recipient, wrong schema, malformed signature, missing recipient", async () => {
    expect((await normalize(req(), { ...REAL, publicFieldsHash: keccak256("0x02") })).receipt.reason).toBe("validator signature");
    expect((await normalize(req("0x000000000000000000000000000000000000bEEF"), REAL)).receipt.reason).toBe("wrong recipient");
    expect((await normalize({ ...req(), schemaId: "another-schema" }, REAL)).receipt.reason).toBe("allocator signature");
    expect((await normalize(req(), { ...REAL, validatorSignature: "0x00" })).receipt.status).toBe("INVALID");
    expect(() => toProofStruct(REAL_SCHEMA, { ...REAL, recipient: undefined })).toThrow(/recipient/);
  });

  it("accepts a result signed by a test allocator/validator pair (same encoding as the contract tests)", async () => {
    const alloc = privateKeyToAccount(keccak256(stringToHex("alloc")));
    const val = privateKeyToAccount(keccak256(stringToHex("val")));
    const recipient = "0x1111111111111111111111111111111111111111" as const;
    const t = idToBytes32("task-1");
    const s = idToBytes32("blackout-proof-of-assets-v1");
    const u = keccak256("0x01");
    const p = keccak256("0x31");
    const allocatorSignature = await alloc.signMessage({
      message: { raw: keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "address" }], [t, s, val.address])) },
    });
    const validatorSignature = await val.signMessage({
      message: {
        raw: keccak256(
          encodeAbiParameters(
            [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }],
            [t, s, u, p, recipient],
          ),
        ),
      },
    });
    const r: TransgateResult = { taskId: "task-1", allocatorAddress: alloc.address, uHash: u, publicFieldsHash: p, recipient, validatorAddress: val.address, allocatorSignature, validatorSignature };
    const { receipt } = await normalize({ schemaId: "blackout-proof-of-assets-v1", label: "PoA", predicate: "balance >= 10000 USD", recipient }, r, { allocator: alloc.address });
    expect(receipt.status).toBe("VALID");
  });

  it("log-safe view never carries raw values", async () => {
    const { receipt } = await normalize(req(), { ...REAL, publicFields: ["secret-balance-12345"] });
    const out = JSON.stringify(logSafe(receipt));
    expect(out).not.toContain("secret-balance");
    expect(logSafe(receipt).rawValue).toBeNull();
  });

  it("freshness states", () => {
    expect(freshness(1000, 3600, 1100)).toBe("Fresh");
    expect(freshness(1000, 3600, 1000 + 3000)).toBe("Expiring Soon");
    expect(freshness(1000, 3600, 1000 + 3601)).toBe("Expired");
    expect(freshness(1000, 3600, 1100, true)).toBe("Consumed");
  });
});
