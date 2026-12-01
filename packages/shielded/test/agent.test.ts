import { beforeAll, describe, expect, it } from "vitest";
import { getAddress } from "viem";
import {
  addressOf,
  checkShieldedSpend,
  initHash,
  randomShieldedKeys,
  ShieldedAgent,
  ShieldedDenied,
  type ShieldedAgentPolicy,
  type ShieldedWallet,
} from "../src";

const TOKEN = getAddress("0x322F0929c4625eD5bAd873c95208D54E1c003b2d");
const ACCOUNT = getAddress("0x62987ab1667028f8c6333a1e8b199f7aeb00bbd1");
const STRANGER = getAddress("0x000000000000000000000000000000000000dEaD");
const NOW = 1_800_000_000;

let policy: ShieldedAgentPolicy;
beforeAll(async () => {
  await initHash();
  policy = {
    asset: TOKEN,
    withdrawTo: [ACCOUNT],
    owner: addressOf(randomShieldedKeys()),
    perCall: 40n,
    daily: 70n,
    validUntil: NOW + 3600,
  };
});

/** Wallet stub with one note of `amount`; the agent only needs balance and select. */
const walletWith = (amount: bigint) =>
  ({
    balance: () => amount,
    select: () => [{ note: { asset: BigInt(TOKEN), amount, owner: 0n, blinding: 1n }, leafIndex: 0 }],
  }) as unknown as ShieldedWallet;

describe("checkShieldedSpend", () => {
  const fresh = { day: 0, spent: 0n };
  const w = (amount: bigint, recipient = ACCOUNT) => ({ kind: "withdraw" as const, amount, recipient });
  it("allows a withdrawal to a listed address within caps", () => {
    expect(checkShieldedSpend(policy, fresh, 100n, w(30n), NOW)).toBeNull();
  });
  it.each([
    ["OverPerCall", w(41n), 100n, fresh],
    ["RecipientNotAllowed", w(10n, STRANGER), 100n, fresh],
    ["InsufficientAllowance", w(30n), 20n, fresh],
    ["OverDaily", w(30n), 100n, { day: Math.floor(NOW / 86_400), spent: 50n }],
    ["AmountZero", w(0n), 100n, fresh],
  ] as const)("denies %s", (reason, s, bal, ledger) => {
    expect(checkShieldedSpend(policy, ledger, bal, s, NOW)).toBe(reason);
  });
  it("resets the daily cap on a new day", () => {
    expect(checkShieldedSpend(policy, { day: 1, spent: 70n }, 100n, w(30n), NOW)).toBeNull();
  });
  it("denies after expiry but still lets the agent return funds to the owner", () => {
    expect(checkShieldedSpend(policy, fresh, 100n, w(10n), NOW + 3601)).toBe("Expired");
    expect(checkShieldedSpend(policy, fresh, 100n, { kind: "return", amount: 100n }, NOW + 3601)).toBeNull();
  });
});

describe("ShieldedAgent", () => {
  it("plans a withdrawal with change back to itself and counts it against the day", () => {
    const a = new ShieldedAgent(randomShieldedKeys(), policy);
    const p = a.plan(walletWith(100n), { kind: "withdraw", amount: 30n, recipient: ACCOUNT }, NOW);
    expect(p.extAmount).toBe(-30n);
    expect(p.recipient).toBe(ACCOUNT);
    expect(p.outputs).toEqual([{ to: a.address, amount: 70n }]);
    a.record({ kind: "withdraw", amount: 30n, recipient: ACCOUNT }, NOW);
    a.record({ kind: "withdraw", amount: 30n, recipient: ACCOUNT }, NOW);
    expect(() => a.plan(walletWith(40n), { kind: "withdraw", amount: 20n, recipient: ACCOUNT }, NOW)).toThrow(
      ShieldedDenied,
    );
  });
  it("throws before proving when the recipient is not listed", () => {
    const a = new ShieldedAgent(randomShieldedKeys(), policy);
    expect(() => a.plan(walletWith(100n), { kind: "withdraw", amount: 5n, recipient: STRANGER }, NOW)).toThrow(
      "RecipientNotAllowed",
    );
  });
  it("returns the whole balance to the owner on its own once expired", () => {
    const a = new ShieldedAgent(randomShieldedKeys(), policy);
    expect(a.autoAction(walletWith(55n), NOW)).toBeNull();
    const s = a.autoAction(walletWith(55n), NOW + 3601);
    expect(s).toEqual({ kind: "return", amount: 55n });
    const p = a.plan(walletWith(55n), s!, NOW + 3601);
    expect(p).toEqual({ inputs: expect.any(Array), outputs: [{ to: policy.owner, amount: 55n }], extAmount: 0n });
  });
});
