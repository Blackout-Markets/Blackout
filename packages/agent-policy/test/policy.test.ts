import { AgentPolicy } from "@blackout/schemas";
import { type Address, toFunctionSelector } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { type ActionRequest, type PolicyState, evaluate, logEntry, policyHash, requestDigest, toSessionGrant } from "../src/index";

const agent = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const NVDA = "0x1111111111111111111111111111111111111111" as Address;
const TSLA = "0x2222222222222222222222222222222222222222" as Address;
const ESCROW = "0x3333333333333333333333333333333333333333" as Address;
const USDG = "0x4444444444444444444444444444444444444444" as Address;

const policy = AgentPolicy.parse({
  owner: "0x5555555555555555555555555555555555555555",
  agentKey: agent.address,
  validAfter: 1_000,
  validUntil: 2_000,
  allowedMarkets: [NVDA],
  allowedContracts: [ESCROW],
  allowedActions: ["CREATE_INTENT", "ACCEPT", "FUND", "REFUND"],
  maxPerTradeUsd: "1000",
  maxDailyUsd: "1500",
  maxOpenIntents: 2,
  policyNonce: `0x${"0".repeat(63)}1`,
});

const base: ActionRequest = {
  action: "FUND",
  agent: agent.address,
  market: NVDA,
  contract: ESCROW,
  notionalUsd: "900",
  proofs: [`0x${"a".repeat(64)}`],
  idempotencyKey: "k1",
  at: 1_500,
};
const state: PolicyState = { spentTodayUsd: "0", openIntents: 0, requiredProofs: { FUND: 1 } };
const run = async (patch: Partial<ActionRequest>, st = state, signer = agent) => {
  const r = { ...base, ...patch };
  return evaluate(policy, r, await signer.signMessage({ message: { raw: requestDigest(r) } }), st);
};

describe("policy engine (§11.2)", () => {
  it("allows an in-policy action", async () => {
    const d = await run({});
    expect(d).toMatchObject({ allowed: true, step: "execute", policyHash: policyHash(policy) });
  });

  it("denies at the first failing step, in brief order", async () => {
    expect((await run({}, state, other)).reason).toBe("BAD_SIGNATURE");
    expect((await run({}, { ...state, revoked: true })).reason).toBe("SESSION_REVOKED");
    expect((await run({ at: 999 })).reason).toBe("SESSION_NOT_STARTED");
    expect((await run({ at: 2_001 })).reason).toBe("SESSION_EXPIRED");
    expect((await run({ action: "WITHDRAW" })).reason).toBe("WITHDRAW_FORBIDDEN");
    expect((await run({ action: "COUNTER" })).reason).toBe("ACTION_NOT_ALLOWED");
    expect((await run({ market: TSLA })).reason).toBe("MARKET_NOT_ALLOWED");
    expect((await run({ notionalUsd: "1000.01" })).reason).toBe("OVER_PER_TRADE");
    expect((await run({}, { ...state, spentTodayUsd: "600.5" })).reason).toBe("OVER_DAILY");
    expect((await run({ action: "CREATE_INTENT" }, { ...state, openIntents: 2 })).reason).toBe("TOO_MANY_OPEN_INTENTS");
    expect((await run({ contract: USDG })).reason).toBe("CONTRACT_NOT_ALLOWED");
    expect((await run({ proofs: [] })).reason).toBe("PROOF_REQUIRED");
  });

  it("a signature does not carry over to an altered request", async () => {
    const sig = await agent.signMessage({ message: { raw: requestDigest(base) } });
    const d = await evaluate(policy, { ...base, notionalUsd: "999" }, sig, state);
    expect(d.reason).toBe("BAD_SIGNATURE");
  });

  it("policy hash changes with any field", () => {
    expect(policyHash({ ...policy, maxDailyUsd: "1501" })).not.toBe(policyHash(policy));
    expect(policyHash({ ...policy, allowedMarkets: [NVDA, TSLA] })).not.toBe(policyHash(policy));
  });

  it("log carries the required fields and no strategy", async () => {
    const d = await run({ market: TSLA });
    const e = logEntry(base, d, "rfq:abc");
    expect(e).toMatchObject({ action: "FUND", allowed: false, reason: "MARKET_NOT_ALLOWED", link: "rfq:abc" });
    const s = JSON.stringify(e).toLowerCase();
    for (const secret of [NVDA, TSLA, ESCROW]) expect(s).not.toContain(secret.toLowerCase());
    // the amount must not leak; hex ids/hashes are random and may contain the digits, so drop them first
    expect(s.replace(/0x[0-9a-f]+/g, "")).not.toContain("900");
  });

  it("derives the onchain grant: only allowed actions/contracts, no withdraw", () => {
    const approve = toFunctionSelector("approve(address,uint256)");
    const g = toSessionGrant(
      { ...policy, allowedActions: [...policy.allowedActions, "WITHDRAW"], allowWithdraw: true },
      {
        FUND: [
          { target: USDG, selector: approve },
          { target: ESCROW, selector: "0x12345678" },
        ],
        COUNTER: [{ target: ESCROW, selector: "0xdeadbeef" }],
        WITHDRAW: [{ target: USDG, selector: toFunctionSelector("transfer(address,uint256)") }],
        REFUND: [{ target: TSLA, selector: "0x87654321" }], // not an allowed contract
      },
      { address: USDG, decimals: 6 },
    );
    expect(g.calls.map((c) => c.selector)).toEqual([approve, "0x12345678"]);
    expect(g.limits[0]).toMatchObject({ perCall: 1_000_000_000n, daily: 1_500_000_000n });
  });
});
