/**
 * Shielded agent: lets an autonomous agent spend from the vault without holding the owner's shielded keys.
 *
 * Why not a contract gate: ShieldedVault.transact is permissionless and the withdrawal recipient is bound only by
 * the proof, so whoever holds a note's spend secret can withdraw it anywhere. A grant on AgentAccount cannot stop
 * that. The enforceable bound is therefore the NOTE, not the call:
 *
 *   1 the agent gets its own random shielded keys (never the owner's)
 *   2 the owner privately transfers an allowance to the agent's shielded address; on-chain worst case = that
 *     allowance, nothing more, even if the agent or its host is fully compromised
 *   3 every spend the agent plans goes through `checkShieldedSpend` first: asset, recipient (withdrawals only to
 *     addresses the owner listed, e.g. their AgentAccount or the escrow), per-call and daily caps, expiry;
 *     change and private transfers may only go back to the agent itself or the owner
 *   4 when the grant expires the agent privately returns whatever is left to the owner (`autoAction`); the owner
 *     revokes simply by not topping the allowance up again
 */
import { type Address, getAddress } from "viem";
import { addressOf, type ShieldedAddress, type ShieldedKeys } from "./keys";
import type { OutputSpec, SpendInput } from "./tx";
import type { ShieldedWallet } from "./wallet";

export type ShieldedAgentPolicy = {
  /** token address the agent may move */
  asset: Address;
  /** public addresses a withdrawal may pay out to */
  withdrawTo: Address[];
  /** owner's shielded address: the only foreign shielded address a note may go to */
  owner: ShieldedAddress;
  perCall: bigint;
  daily: bigint;
  /** unix seconds */
  validUntil: number;
};

export type ShieldedSpend =
  | { kind: "withdraw"; amount: bigint; recipient: Address }
  | { kind: "return"; amount: bigint };

export type ShieldedDenial =
  | "Expired"
  | "AmountZero"
  | "OverPerCall"
  | "OverDaily"
  | "RecipientNotAllowed"
  | "InsufficientAllowance";

export type ShieldedLedger = { day: number; spent: bigint };

const DAY = 86_400;

/** Pure policy check; returns null when the spend is allowed. Returning funds to the owner is always allowed. */
export function checkShieldedSpend(
  p: ShieldedAgentPolicy,
  ledger: ShieldedLedger,
  balance: bigint,
  s: ShieldedSpend,
  now: number,
): ShieldedDenial | null {
  if (s.amount <= 0n) return "AmountZero";
  if (s.amount > balance) return "InsufficientAllowance";
  if (s.kind === "return") return null;
  if (now > p.validUntil) return "Expired";
  if (s.amount > p.perCall) return "OverPerCall";
  const spent = ledger.day === Math.floor(now / DAY) ? ledger.spent : 0n;
  if (spent + s.amount > p.daily) return "OverDaily";
  const r = getAddress(s.recipient);
  if (!p.withdrawTo.some((a) => getAddress(a) === r)) return "RecipientNotAllowed";
  return null;
}

export class ShieldedDenied extends Error {
  constructor(readonly reason: ShieldedDenial) {
    super(`shielded spend denied: ${reason}`);
  }
}

/** Inputs, outputs and extAmount for planTransact, after the policy check. Change always returns to the agent. */
export type ShieldedAgentPlan = {
  inputs: SpendInput[];
  outputs: OutputSpec[];
  extAmount: bigint;
  recipient?: Address;
};

export class ShieldedAgent {
  ledger: ShieldedLedger = { day: 0, spent: 0n };

  constructor(
    readonly keys: ShieldedKeys,
    readonly policy: ShieldedAgentPolicy,
  ) {}

  get address(): ShieldedAddress {
    return addressOf(this.keys);
  }

  /** Plans a spend from a freshly synced wallet. Throws ShieldedDenied before any proof is generated. */
  plan(w: ShieldedWallet, s: ShieldedSpend, now = Math.floor(Date.now() / 1000)): ShieldedAgentPlan {
    const asset = BigInt(this.policy.asset);
    const denial = checkShieldedSpend(this.policy, this.ledger, w.balance(asset), s, now);
    if (denial) throw new ShieldedDenied(denial);
    const inputs = w.select(asset, s.amount);
    const change = inputs.reduce((a, i) => a + i.note.amount, 0n) - s.amount;
    const outputs: OutputSpec[] = [];
    if (s.kind === "return") outputs.push({ to: this.policy.owner, amount: s.amount });
    if (change > 0n) outputs.push({ to: this.address, amount: change });
    if (s.kind === "return") return { inputs, outputs, extAmount: 0n };
    return { inputs, outputs, extAmount: -s.amount, recipient: s.recipient };
  }

  /** Call after the transact landed, so the daily cap counts it. */
  record(s: ShieldedSpend, now = Math.floor(Date.now() / 1000)): void {
    if (s.kind === "return") return;
    const day = Math.floor(now / DAY);
    this.ledger = { day, spent: (this.ledger.day === day ? this.ledger.spent : 0n) + s.amount };
  }

  /** What the agent should do on its own right now: return everything once the grant has expired. */
  autoAction(w: ShieldedWallet, now = Math.floor(Date.now() / 1000)): ShieldedSpend | null {
    const bal = w.balance(BigInt(this.policy.asset));
    if (now > this.policy.validUntil && bal > 0n) return { kind: "return", amount: bal };
    return null;
  }
}
