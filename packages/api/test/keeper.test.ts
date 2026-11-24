import { AGREEMENT_ENGINE_ABI } from "@blackout/proofs";
import { encodeFunctionData, getAddress, parseAbi, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { agreementTuple, hashAgreement, type AgreementStruct } from "../src/agreements";
import { agreementFromInput } from "../src/keeper";

const A = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const ENGINE = A(0xe1);
const ACCOUNT = A(0xac);
const a: AgreementStruct = {
  payer: A(0xa),
  payee: A(0xb),
  asset: A(0xc),
  amount: "1000",
  deadline: 1_800_003_600,
  salt: `0x${"11".repeat(32)}`,
  conditions: [{ module: A(6), params: `0x${"0d".padStart(64, "0")}` as Hex }],
};
const create = encodeFunctionData({ abi: AGREEMENT_ENGINE_ABI, functionName: "create", args: [agreementTuple(a)] } as never);
const SESSION = parseAbi(["function executeAsSession(address agent, address target, uint256 value, bytes data) returns (bytes)"]);

describe("keeper: recover agreements from create transactions", () => {
  it("decodes a direct engine.create call", () => {
    const got = agreementFromInput(ENGINE, create, ENGINE)!;
    expect(hashAgreement(got)).toBe(hashAgreement(a));
  });

  it("decodes create sent through AgentAccount.executeAsSession", () => {
    const wrapped = encodeFunctionData({ abi: SESSION, functionName: "executeAsSession", args: [A(0x77), ENGINE, 0n, create] });
    expect(hashAgreement(agreementFromInput(ACCOUNT, wrapped, ENGINE)!)).toBe(hashAgreement(a));
  });

  it("ignores calls to other targets, other functions and garbage", () => {
    const elsewhere = encodeFunctionData({ abi: SESSION, functionName: "executeAsSession", args: [A(0x77), A(0x99), 0n, create] });
    expect(agreementFromInput(ACCOUNT, elsewhere, ENGINE)).toBeUndefined();
    const finalize = encodeFunctionData({ abi: AGREEMENT_ENGINE_ABI, functionName: "finalize", args: [`0x${"22".repeat(32)}`, agreementTuple(a)] } as never);
    expect(agreementFromInput(ENGINE, finalize, ENGINE)).toBeUndefined();
    expect(agreementFromInput(ENGINE, "0xdeadbeef", ENGINE)).toBeUndefined();
    expect(agreementFromInput(null, create, ENGINE)).toBeUndefined();
  });
});
