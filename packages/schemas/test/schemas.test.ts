import { describe, expect, it } from "vitest";
import { AgentPolicy, PrivateIntent, Condition, canTransition, privacyModeAvailable } from "../src";

const A = "0x" + "11".repeat(20);
const H = "0x" + "ab".repeat(32);

describe("PrivateIntent", () => {
  const base = {
    intentId: H, maker: A, market: A, side: "BUY", sizeCommitment: H, deadline: 1, settlementAsset: A,
    visibilityPolicy: "MAKER_ONLY", privacyMode: "PRIVATE_COORDINATION", requiredProofTypes: ["FUNDING"], status: "OPEN",
  };
  it("accepts commitments", () => expect(PrivateIntent.safeParse(base).success).toBe(true));
  it("rejects a plaintext size field (no accidental leak)", () =>
    expect(PrivateIntent.safeParse({ ...base, size: "500000" }).success).toBe(false));
});

describe("AgentPolicy", () => {
  const p = {
    owner: A, agentKey: A, validAfter: 1, validUntil: 2, allowedMarkets: [A], allowedContracts: [A],
    allowedActions: ["QUOTE"], maxPerTradeUsd: "5000", maxDailyUsd: "25000", maxOpenIntents: 3, policyNonce: H,
  };
  it("defaults allowWithdraw to false", () => expect(AgentPolicy.parse(p).allowWithdraw).toBe(false));
  it("rejects WITHDRAW without allowWithdraw", () =>
    expect(AgentPolicy.safeParse({ ...p, allowedActions: ["WITHDRAW"] }).success).toBe(false));
  it("rejects inverted validity window", () => expect(AgentPolicy.safeParse({ ...p, validUntil: 0 }).success).toBe(false));
});

describe("Condition", () => {
  it("parses nested boolean composition", () => {
    const c = { kind: "AND", children: [{ kind: "TIME", op: "LTE", timestamp: 10 }, { kind: "PROOF", proofType: "FUNDING", verifier: A }] };
    expect(Condition.safeParse(c).success).toBe(true);
  });
  it("rejects threshold > children", () => {
    const c = { kind: "THRESHOLD", threshold: 3, children: [{ kind: "TIME", op: "LTE", timestamp: 10 }] };
    expect(Condition.safeParse(c).success).toBe(false);
  });
});

describe("RFQ state machine", () => {
  it("cannot settle from OPEN", () => expect(canTransition("OPEN", "SETTLED")).toBe(false));
  it("terminal states are terminal", () => expect(canTransition("EXPIRED", "OPEN")).toBe(false));
});

describe("privacy modes", () => {
  it("BLACKOUT mode unavailable with only encrypted quotes", () =>
    expect(privacyModeAvailable("BLACKOUT", new Set(["encrypted_quotes"]))).toBe(false));
});
