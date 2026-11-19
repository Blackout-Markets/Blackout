/**
 * @blackout/agent-policy — the offchain half of brief §11.2.
 *
 * Every agent action passes, in order: authentication → session valid → action allowed → market allowed →
 * amount within limit → contract allowlisted → proof requirements → execute. The first failing step is the
 * denial reason. The onchain half is AgentAccount: `toSessionGrant` derives its grantSession arguments from the
 * same policy, so a bug or bypass here is still capped by the account (calls, window, per-call and daily spend).
 * Things only the offchain engine can see (markets, USD notional, open intents, proofs) are enforced here.
 */
import type { AgentAction, AgentPolicy } from "@blackout/schemas";
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  getAddress,
  hashTypedData,
  keccak256,
  parseUnits,
  recoverMessageAddress,
  stringToHex,
  toFunctionSelector,
} from "viem";

export type { AgentAction, AgentPolicy };

// ── policy hash ──

const POLICY_DOMAIN = { name: "BLACKOUT Agent Policy", version: "1" } as const;
const POLICY_TYPES = {
  AgentPolicy: [
    { name: "owner", type: "address" },
    { name: "agentKey", type: "address" },
    { name: "validAfter", type: "uint64" },
    { name: "validUntil", type: "uint64" },
    { name: "allowedMarkets", type: "address[]" },
    { name: "allowedContracts", type: "address[]" },
    { name: "allowedActions", type: "string[]" },
    { name: "maxPerTradeUsd", type: "string" },
    { name: "maxDailyUsd", type: "string" },
    { name: "maxOpenIntents", type: "uint32" },
    { name: "allowWithdraw", type: "bool" },
    { name: "policyNonce", type: "bytes32" },
  ],
} as const;

/** EIP-712 hash of the policy. The owner signs this; AgentAccount stores it with the grant; logs reference it. */
export function policyHash(p: AgentPolicy): Hex {
  return hashTypedData({
    domain: POLICY_DOMAIN,
    types: POLICY_TYPES,
    primaryType: "AgentPolicy",
    message: {
      ...p,
      owner: getAddress(p.owner),
      agentKey: getAddress(p.agentKey),
      validAfter: BigInt(p.validAfter),
      validUntil: BigInt(p.validUntil),
      allowedMarkets: p.allowedMarkets.map((a) => getAddress(a)),
      allowedContracts: p.allowedContracts.map((a) => getAddress(a)),
      policyNonce: p.policyNonce as Hex,
    },
  });
}

/** For wallets: sign with signTypedData({ ...POLICY_TYPED, message }). */
export const POLICY_TYPED = { domain: POLICY_DOMAIN, types: POLICY_TYPES, primaryType: "AgentPolicy" } as const;

// ── action request ──

/** What an agent asks to do. `notionalUsd` is a decimal string; never a float. */
export type ActionRequest = {
  action: AgentAction;
  agent: Address;
  market?: Address; // Stock Token address for market actions
  contract?: Address; // contract the action will call
  notionalUsd?: string;
  proofs?: Hex[]; // proof ids already verified in the ProofRegistry
  idempotencyKey: string;
  at: number; // unix seconds
};

/** Canonical bytes the agent key signs, so a relay cannot forge or replay a request under another key. */
export function requestDigest(r: ActionRequest): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "string" },
        { type: "string" },
        { type: "address" },
        { type: "address" },
        { type: "address" },
        { type: "string" },
        { type: "bytes32[]" },
        { type: "string" },
        { type: "uint64" },
      ],
      [
        "blackout.agent.request.v1",
        r.action,
        getAddress(r.agent),
        getAddress(r.market ?? ZERO),
        getAddress(r.contract ?? ZERO),
        r.notionalUsd ?? "0",
        r.proofs ?? [],
        r.idempotencyKey,
        BigInt(r.at),
      ],
    ),
  );
}

const ZERO = "0x0000000000000000000000000000000000000000" as Address;

/** State the engine needs that is not in the request. Supplied by the caller's store. */
export type PolicyState = {
  spentTodayUsd: string; // already-approved notional in the current UTC day
  openIntents: number;
  /** proof requirements per action, e.g. FUND needs a funding proof */
  requiredProofs?: Partial<Record<AgentAction, number>>;
  revoked?: boolean;
};

export type DenyReason =
  | "BAD_SIGNATURE"
  | "SESSION_REVOKED"
  | "SESSION_NOT_STARTED"
  | "SESSION_EXPIRED"
  | "ACTION_NOT_ALLOWED"
  | "WITHDRAW_FORBIDDEN"
  | "MARKET_NOT_ALLOWED"
  | "OVER_PER_TRADE"
  | "OVER_DAILY"
  | "TOO_MANY_OPEN_INTENTS"
  | "CONTRACT_NOT_ALLOWED"
  | "PROOF_REQUIRED";

export type Decision = {
  allowed: boolean;
  step: (typeof STEPS)[number] | "execute";
  reason?: DenyReason;
  policyHash: Hex;
  requestDigest: Hex;
};

export const STEPS = [
  "authentication",
  "session",
  "action",
  "market",
  "amount",
  "contract",
  "proof",
] as const;

const MARKET_ACTIONS: AgentAction[] = ["CREATE_INTENT", "CREATE_RFQ", "QUOTE", "COUNTER", "ACCEPT", "FUND"];
const USD_DECIMALS = 6;
const usd = (s: string) => parseUnits(s, USD_DECIMALS);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Run the §11.2 pipeline. Pure apart from signature recovery; never throws for a denial. */
export async function evaluate(
  policy: AgentPolicy,
  req: ActionRequest,
  signature: Hex,
  state: PolicyState,
): Promise<Decision> {
  const ph = policyHash(policy);
  const digest = requestDigest(req);
  const deny = (step: Decision["step"], reason: DenyReason): Decision => ({
    allowed: false,
    step,
    reason,
    policyHash: ph,
    requestDigest: digest,
  });

  // authentication: the request is signed by the policy's agent key, and names it
  let signer: Address | undefined;
  try {
    signer = await recoverMessageAddress({ message: { raw: digest }, signature });
  } catch {
    signer = undefined;
  }
  if (!signer || !same(signer, policy.agentKey) || !same(req.agent, policy.agentKey)) {
    return deny("authentication", "BAD_SIGNATURE");
  }

  // session
  if (state.revoked) return deny("session", "SESSION_REVOKED");
  if (req.at < policy.validAfter) return deny("session", "SESSION_NOT_STARTED");
  if (req.at > policy.validUntil) return deny("session", "SESSION_EXPIRED");

  // action
  if (req.action === "WITHDRAW" && !policy.allowWithdraw) return deny("action", "WITHDRAW_FORBIDDEN");
  if (!policy.allowedActions.includes(req.action)) return deny("action", "ACTION_NOT_ALLOWED");

  // market
  if (MARKET_ACTIONS.includes(req.action)) {
    if (!req.market || !policy.allowedMarkets.some((m) => same(m, req.market!))) {
      return deny("market", "MARKET_NOT_ALLOWED");
    }
  }

  // amount
  const n = usd(req.notionalUsd ?? "0");
  if (n > usd(policy.maxPerTradeUsd)) return deny("amount", "OVER_PER_TRADE");
  if (usd(state.spentTodayUsd) + n > usd(policy.maxDailyUsd)) return deny("amount", "OVER_DAILY");
  if ((req.action === "CREATE_INTENT" || req.action === "CREATE_RFQ") && state.openIntents >= policy.maxOpenIntents) {
    return deny("amount", "TOO_MANY_OPEN_INTENTS");
  }

  // contract
  if (req.contract && !policy.allowedContracts.some((c) => same(c, req.contract!))) {
    return deny("contract", "CONTRACT_NOT_ALLOWED");
  }

  // proof
  const need = state.requiredProofs?.[req.action] ?? 0;
  if ((req.proofs?.length ?? 0) < need) return deny("proof", "PROOF_REQUIRED");

  return { allowed: true, step: "execute", policyHash: ph, requestDigest: digest };
}

// ── decision log ──

/**
 * Required log fields (brief §11.2): attempted action, decision, policy hash, denial reason, tx/intent link.
 * Deliberately absent: market, notional, contract, proofs. The request digest lets the owner, who holds the
 * request, prove what was decided without the log revealing strategy.
 */
export type LogEntry = {
  id: string;
  at: number;
  agent: Address;
  action: AgentAction;
  allowed: boolean;
  step: Decision["step"];
  reason?: DenyReason;
  policyHash: Hex;
  requestDigest: Hex;
  link?: string;
};

export function logEntry(req: ActionRequest, d: Decision, link?: string): LogEntry {
  return {
    id: keccak256(stringToHex(`${d.requestDigest}:${req.idempotencyKey}`)),
    at: req.at,
    agent: getAddress(req.agent),
    action: req.action,
    allowed: d.allowed,
    step: d.step,
    ...(d.reason ? { reason: d.reason } : {}),
    policyHash: d.policyHash,
    requestDigest: d.requestDigest,
    ...(link ? { link } : {}),
  };
}

// ── onchain grant ──

export type SessionCall = { target: Address; selector: Hex };

const T1_TERMS = "(address,address,address,uint256,address,uint256,uint64,bytes32)";
/** The on-chain calls each action needs against the T1 BilateralEscrow, for `toSessionGrant`. */
export function t1SessionCalls(escrow: Address, payToken: Address): Partial<Record<AgentAction, SessionCall[]>> {
  return {
    FUND: [
      { target: payToken, selector: toFunctionSelector("approve(address,uint256)") },
      { target: escrow, selector: toFunctionSelector(`fund(bytes32,${T1_TERMS})`) },
    ],
    REFUND: [{ target: escrow, selector: toFunctionSelector(`refund(bytes32,${T1_TERMS})`) }],
  };
}

/** AgentAccount owner/admin surface used by UIs. */
export const AGENT_ACCOUNT_ADMIN_ABI = [
  {
    type: "function",
    name: "grantSession",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agent", type: "address" },
      { name: "validAfter", type: "uint48" },
      { name: "validUntil", type: "uint48" },
      { name: "policyHash", type: "bytes32" },
      { name: "calls", type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "selector", type: "bytes4" }] },
      { name: "limits", type: "tuple[]", components: [{ name: "token", type: "address" }, { name: "perCall", type: "uint128" }, { name: "daily", type: "uint128" }] },
    ],
    outputs: [],
  },
  { type: "function", name: "revokeSession", stateMutability: "nonpayable", inputs: [{ name: "agent", type: "address" }], outputs: [] },
] as const;
export type SessionLimit = { token: Address; perCall: bigint; daily: bigint };

/**
 * Derive AgentAccount.grantSession arguments from the policy.
 * `calls` maps each allowed action to the (target, selector) pairs it needs; only allowed actions on allowed
 * contracts are granted. USD caps become caps in the settlement token (assumed ~1 USD, e.g. USDG).
 */
export function toSessionGrant(
  policy: AgentPolicy,
  calls: Partial<Record<AgentAction, SessionCall[]>>,
  usdToken: { address: Address; decimals: number },
) {
  const granted: SessionCall[] = [];
  for (const a of policy.allowedActions) {
    if (a === "WITHDRAW") continue; // AgentAccount has no withdraw grant; withdrawals stay with the root key
    for (const c of calls[a] ?? []) {
      const allowedTarget =
        same(c.target, usdToken.address) || policy.allowedContracts.some((x) => same(x, c.target));
      if (allowedTarget && !granted.some((g) => same(g.target, c.target) && g.selector === c.selector)) {
        granted.push({ target: getAddress(c.target), selector: c.selector });
      }
    }
  }
  return {
    agent: getAddress(policy.agentKey),
    validAfter: policy.validAfter,
    validUntil: policy.validUntil,
    policyHash: policyHash(policy),
    calls: granted,
    limits: [
      {
        token: getAddress(usdToken.address),
        perCall: parseUnits(policy.maxPerTradeUsd, usdToken.decimals),
        daily: parseUnits(policy.maxDailyUsd, usdToken.decimals),
      },
    ] satisfies SessionLimit[],
  };
}
