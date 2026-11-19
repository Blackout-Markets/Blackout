import { describe, expect, it } from "vitest";
import { conditionCommitment, proofConditionParams, proofIdOf, proofTypeId, proofTypeOf, publicSignalsHash } from "../src";
import { encodeAbiParameters, keccak256, type Hex } from "viem";

const one = ("0x" + "00".repeat(31) + "01") as Hex;
const ff = ("0x" + "00".repeat(31) + "ff") as Hex;

describe("hash parity with contracts", () => {
  it("proof type id is keccak of the versioned label (matches forge T_TRANSACT)", () => {
    // cast keccak "blackout.proof.shielded-transact.v1"
    expect(proofTypeId("SHIELDED_TRANSACT")).toBe("0xec4cabd11935a6165c460d7b3f5c1f16fa200c0f97898e12ca99d08522ee9d9e");
    expect(proofTypeOf(proofTypeId("FUNDING"))).toBe("FUNDING");
    expect(proofTypeOf(one)).toBeUndefined();
  });

  it("publicSignalsHash = keccak256(abi.encodePacked(bytes32[]))", () => {
    // cast keccak $(cast abi-encode --packed "f(bytes32[])" "[0x..01,0x..ff]")
    expect(publicSignalsHash([one, ff])).toBe("0xf806280aa4dfe145596c627f696302876be30d4ea721e7e2b62aecde7954710a");
  });

  it("proofId and condition params use abi.encode(bytes32,bytes32)", () => {
    const enc = encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [one, ff]);
    expect(proofConditionParams(one, ff)).toBe(enc);
    expect(proofIdOf(one, ff)).toBe(keccak256(enc));
  });

  it("condition commitment distinguishes empty, order and params", () => {
    const m = "0x" + "11".repeat(20);
    const a = { module: m as Hex, params: proofConditionParams(one, ff) };
    const b = { module: m as Hex, params: proofConditionParams(ff, one) };
    const empty = conditionCommitment([]);
    expect(empty).not.toBe(conditionCommitment([a]));
    expect(conditionCommitment([a, b])).not.toBe(conditionCommitment([b, a]));
  });
});
