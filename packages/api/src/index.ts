/**
 * @blackout/api — REST v1 as a framework-free Fetch handler: `(Request) => Promise<Response>`.
 * apps/web mounts it at /api/v1; the SDK tests call it in-process. Nothing here holds keys or moves funds:
 * every write is either an EIP-712 signed coordination request (verified by the relay) or returns an
 * unsigned transaction the caller signs with its own wallet.
 */
import { evaluate, policyHash, POLICY_TYPED, type ActionRequest, type PolicyState } from "@blackout/agent-policy";
import {
  CoordinationRelay,
  EscrowTerms,
  hashTerms,
  RelayError,
  termsTuple,
  type EscrowTerms as Terms,
} from "@blackout/private-rfq";
import { BILATERAL_ESCROW_ABI } from "@blackout/proofs";
import { z } from "zod";
import { AgentPolicy, type BlackoutReceipt, type Market } from "@blackout/schemas";
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  parseSignature,
  stringToHex,
  verifyTypedData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import { WebhookError, type WebhookHub } from "./webhooks";
import { ZkPassApiError, zkpassAgentProofPolicy, zkpassConsume, zkpassPrepare, zkpassReceipt, zkpassRequirement, zkpassSessionWithProof, zkpassSettlementRequirements, zkpassStatus, zkpassVerify, type ZkPassConfig } from "./zkpass";
import { AgreementError, agreementStatus, availableTemplates, prepareAgreement, prepareAttest, prepareVesting, prepareCall, prepareObject, prepareTrigger, FEED_ABI, TEMPLATES, type AgreementContracts, type AgreementStruct } from "./agreements";

export * from "./monitor";
export * from "./webhooks";
export * from "./agreements";
export * from "./keeper";
export * from "./zkpass";
export const API_VERSION = "v1";

export type ReceiptLookup = { ok: true; receipt: BlackoutReceipt } | { ok: false; status: number; error: string };

export type ApiDeps = {
  relay: CoordinationRelay;
  defaultChainId: number;
  chainIds: number[];
  markets: (chainId: number) => Market[];
  /** T1 deployment for a chain, undefined if none. */
  escrow: (chainId: number) => Promise<Address | undefined>;
  /** AgreementEngine + condition modules for a chain; undefined if none. */
  agreements?: (chainId: number) => Promise<AgreementContracts | undefined>;
  client: (chainId: number) => PublicClient | undefined;
  receipt: (chainId: number, id: string) => Promise<ReceiptLookup>;
  now?: () => number;
  basePath?: string; // default "/api/v1"
  /** Signed webhooks. Without a hub, /webhooks answers 503. */
  webhooks?: WebhookHub;
  /** API keys: secret -> owner name. Sent as `x-api-key`. Required for /webhooks; when set, also for every write. */
  apiKeys?: Record<string, string>;
  /** Requests per minute per API key (or per client IP when anonymous). Default 120 / 30. 0 disables. */
  rateLimit?: { keyed?: number; anonymous?: number };
  /** BLACKOUT × zkPass (docs/ZKPASS_INTEGRATION.md). Without it, /proofs/* answers 404 NOT_CONFIGURED. */
  zkpass?: ZkPassConfig;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Unsigned transaction plus what it does, so callers (and the SDK) can show the risk before signing. */
export type PreparedTx = {
  chainId: number;
  from: Address;
  to: Address;
  data: Hex;
  value: "0";
  summary: string;
  /** ERC-20 allowance the escrow needs before `to` can succeed; omitted when none. */
  approval?: { token: Address; spender: Address; amount: string; tx: { to: Address; data: Hex } };
};

export type DealView = {
  settlementId: Hex;
  chainId: number;
  escrow: Address;
  termsHash: Hex;
  buyerFunded: boolean;
  sellerFunded: boolean;
  closed: boolean;
  status: "OPEN" | "PARTIALLY_FUNDED" | "CLOSED";
};

const AGENT_ACCOUNT_ABI = parseAbi([
  "function owner() view returns (address)",
  "function sessions(address) view returns (uint48 validAfter, uint48 validUntil, uint64 epoch, bytes32 policyHash)",
  "function remainingToday(address agent, address token) view returns (uint256 perCall, uint256 daily)",
]);

const NOT_IN_V1: Record<string, string> = {
  intents: "public intents are not offered in v1; use a private RFQ (POST /rfqs)",
  proofs:
    "proof storage and lifecycle reads are not offered in v1; use POST /proofs/zkpass/prepare, POST /proofs/zkpass/verify and GET /proofs/zkpass/requirement",
  finalize: "T1 escrow settles atomically when the second party funds; there is no separate finalize",
};

const json = (body: unknown, status = 200, extra?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
  });

const fail = (e: ApiError) => json({ error: { code: e.code, message: e.message } }, e.status);

const bad = (msg: string, code = "BAD_REQUEST") => new ApiError(400, code, msg);
const hex32 = (s: string) => /^0x[0-9a-fA-F]{64}$/.test(s);
const MAX_BODY = 256 * 1024;
const IDEMPOTENCY_TTL = 24 * 3600;

type Ctx = { req: Request; url: URL; chainId: number; body: unknown; owner?: string };
type Handler = (c: Ctx, params: string[]) => Promise<unknown>;

export function createApi(deps: ApiDeps): (req: Request) => Promise<Response> {
  const base = deps.basePath ?? "/api/v1";
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const idem = new Map<string, { at: number; bodyHash: Hex; status: number; payload: unknown }>();
  const buckets = new Map<string, { tokens: number; at: number }>();
  const hub = deps.webhooks;

  /** Token bucket, refilled continuously; returns remaining tokens or throws 429. */
  const limit = (id: string, perMinute: number) => {
    if (!perMinute) return undefined;
    const t = now();
    const b = buckets.get(id) ?? { tokens: perMinute, at: t };
    b.tokens = Math.min(perMinute, b.tokens + ((t - b.at) * perMinute) / 60);
    b.at = t;
    if (b.tokens < 1) {
      buckets.set(id, b);
      throw new ApiError(429, "RATE_LIMITED", `limit ${perMinute}/min; retry in ${Math.ceil((60 * (1 - b.tokens)) / perMinute)} s`);
    }
    b.tokens -= 1;
    buckets.set(id, b);
    if (buckets.size > 50_000) for (const [k, v] of buckets) if (t - v.at > 120) buckets.delete(k);
    return Math.floor(b.tokens);
  };

  const needOwner = (c: Ctx) => {
    if (!hub) throw new ApiError(503, "WEBHOOKS_DISABLED", "webhooks are not enabled on this deployment");
    if (!c.owner) throw new ApiError(401, "API_KEY_REQUIRED", "webhooks need an API key (x-api-key)");
    return { hub, owner: c.owner };
  };
  const whCall = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof WebhookError) throw bad(e.message);
      throw e;
    }
  };

  const relayCall = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof RelayError) throw new ApiError(e.status, "RELAY_REJECTED", e.message);
      throw e;
    }
  };

  /** Signed inbox read: `authorization: Blackout <base64url(JSON ReadRequest)>` (see SDK `readAuth`). */
  const inbox = async (c: Ctx) => {
    const h = c.req.headers.get("authorization") ?? "";
    const m = /^Blackout ([A-Za-z0-9_-]+=*)$/.exec(h);
    if (!m) throw new ApiError(401, "UNAUTHENTICATED", "signed read required: authorization: Blackout <base64url ReadRequest>");
    let read: unknown;
    try {
      read = JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8"));
    } catch {
      throw new ApiError(401, "UNAUTHENTICATED", "authorization payload is not base64url JSON");
    }
    return relayCall(() => deps.relay.inbox(read));
  };

  const needEscrow = async (chainId: number) => {
    const escrow = await deps.escrow(chainId);
    const client = deps.client(chainId);
    if (!escrow || !client) throw new ApiError(404, "NOT_DEPLOYED", `settlement contracts are not deployed on chain ${chainId}`);
    return { escrow, client };
  };

  const readDeal = async (chainId: number, id: string): Promise<DealView> => {
    if (!hex32(id)) throw bad("settlement id must be 32-byte hex");
    const { escrow, client } = await needEscrow(chainId);
    const [termsHash, buyerFunded, sellerFunded, closed] = (await client.readContract({
      address: escrow,
      abi: BILATERAL_ESCROW_ABI,
      functionName: "deals",
      args: [id as Hex],
    })) as readonly [Hex, boolean, boolean, boolean];
    if (/^0x0+$/.test(termsHash)) throw new ApiError(404, "NOT_FOUND", "no settlement with this id on this chain");
    const status = closed ? "CLOSED" : buyerFunded || sellerFunded ? "PARTIALLY_FUNDED" : "OPEN";
    return { settlementId: id as Hex, chainId, escrow, termsHash, buyerFunded, sellerFunded, closed, status };
  };

  const PERMIT_READ_ABI = parseAbi([
    "function eip712Domain() view returns (bytes1, string, string, uint256, address, bytes32, uint256[])",
    "function nonces(address) view returns (uint256)",
    "function name() view returns (string)",
    "function FUND_TYPEHASH() view returns (bytes32)",
  ]);
  const FUND_TYPES = { Fund: [{ name: "settlementId", type: "bytes32" }, { name: "party", type: "address" }] } as const;
  const PERMIT_TYPES = {
    Permit: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
  } as const;
  const escrowDomain = (chainId: number, escrow: Address) => ({ name: "BLACKOUT BilateralEscrow", version: "1", chainId, verifyingContract: escrow });

  /** Shared checks for funding one leg as `party`: the deal exists, terms match, it is open and this side is unfunded. */
  const fundingLeg = async (c: Ctx, id: string, party: string | undefined, rawTerms: unknown) => {
    if (!party || !isAddress(party)) throw bad("`from` / `party` must be the funding party's address");
    const parsed = EscrowTerms.safeParse(rawTerms);
    if (!parsed.success) throw bad("`terms` must be BilateralEscrow.Terms with base-unit string amounts");
    const terms = parsed.data as Terms;
    const deal = await readDeal(c.chainId, id);
    if (hashTerms(terms) !== deal.termsHash) throw new ApiError(409, "TERMS_MISMATCH", "terms do not hash to this settlement");
    if (deal.closed) throw new ApiError(409, "CLOSED", "settlement is already closed");
    if (now() > terms.deadline) throw new ApiError(409, "PAST_DEADLINE", "funding deadline has passed; use refund");
    const who = getAddress(party);
    const isBuyer = who.toLowerCase() === terms.buyer.toLowerCase();
    if (!isBuyer && who.toLowerCase() !== terms.seller.toLowerCase()) throw new ApiError(403, "NOT_PARTY", "`from` is neither buyer nor seller");
    if (isBuyer ? deal.buyerFunded : deal.sellerFunded) throw new ApiError(409, "ALREADY_FUNDED", "this side is already funded");
    const token = getAddress(isBuyer ? terms.payToken : terms.deliverToken);
    const amount = isBuyer ? terms.payAmount : terms.deliverAmount;
    return { deal, terms, party: who, isBuyer, token, amount, settles: isBuyer ? deal.sellerFunded : deal.buyerFunded };
  };

  /** The escrow on this chain must have `fundFor` (added after the first testnet deploy). */
  const needGasless = async (chainId: number) => {
    const { escrow, client } = await needEscrow(chainId);
    try {
      await client.readContract({ address: escrow, abi: PERMIT_READ_ABI, functionName: "FUND_TYPEHASH" });
    } catch {
      throw new ApiError(409, "GASLESS_NOT_DEPLOYED", `the BilateralEscrow on chain ${chainId} predates gasless funding (fundFor); create the deal on the current escrow`);
    }
    return { escrow, client };
  };

  /** Body {from, terms}: the two EIP-712 messages the party signs off-chain (no gas) for a relayer to submit its leg. */
  const prepareGasless = async (c: Ctx, id: string) => {
    const b = (c.body ?? {}) as { from?: string; terms?: unknown; permitDeadline?: number };
    const { escrow, client } = await needGasless(c.chainId);
    const leg = await fundingLeg(c, id, b.from, b.terms);
    let permit: unknown = null;
    try {
      const nonce = await client.readContract({ address: leg.token, abi: PERMIT_READ_ABI, functionName: "nonces", args: [leg.party] });
      let name: string;
      let version = "1";
      try {
        const d = await client.readContract({ address: leg.token, abi: PERMIT_READ_ABI, functionName: "eip712Domain" });
        name = d[1];
        version = d[2];
      } catch {
        name = await client.readContract({ address: leg.token, abi: PERMIT_READ_ABI, functionName: "name" });
      }
      const deadline = b.permitDeadline ?? leg.terms.deadline;
      permit = {
        domain: { name, version, chainId: c.chainId, verifyingContract: leg.token },
        types: PERMIT_TYPES,
        primaryType: "Permit",
        message: { owner: leg.party, spender: escrow, value: leg.amount, nonce: nonce.toString(), deadline: String(deadline) },
      };
    } catch {
      permit = null; // token without EIP-2612: the party approves once (that tx needs gas), funding stays gasless
    }
    return {
      chainId: c.chainId,
      party: leg.party,
      fund: { domain: escrowDomain(c.chainId, escrow), types: FUND_TYPES, primaryType: "Fund", message: { settlementId: id, party: leg.party } },
      permit,
      next: `POST /settlements/${id}/fund-for with {party, terms, signature, permitSignature, permitDeadline}; any wallet may submit the returned call`,
      summary: `Sign to let any relayer deposit ${leg.amount} base units of ${leg.token} as ${leg.isBuyer ? "buyer" : "seller"} of this settlement. The signature covers this one leg of this one deal; the relayer pays gas and cannot redirect funds.`,
    };
  };

  /** Body {party, terms, signature, permitSignature?, permitDeadline?, from?}: checks the Fund signature, returns `fundFor`. */
  const prepareFundFor = async (c: Ctx, id: string): Promise<PreparedTx> => {
    const b = (c.body ?? {}) as { party?: string; terms?: unknown; signature?: string; permitSignature?: string; permitDeadline?: number | string; from?: string };
    const { escrow, client } = await needGasless(c.chainId);
    const leg = await fundingLeg(c, id, b.party, b.terms);
    if (!b.signature || !/^0x[0-9a-fA-F]+$/.test(b.signature)) throw bad("`signature` (the party's Fund signature) is required");
    const ok = await client
      .verifyTypedData({ address: leg.party, domain: escrowDomain(c.chainId, escrow), types: FUND_TYPES, primaryType: "Fund", message: { settlementId: id as Hex, party: leg.party }, signature: b.signature as Hex })
      .catch(() => false);
    if (!ok) throw new ApiError(401, "BAD_SIGNATURE", "signature is not the party's Fund signature for this settlement");
    let permit = { deadline: 0n, v: 0, r: ("0x" + "0".repeat(64)) as Hex, s: ("0x" + "0".repeat(64)) as Hex };
    if (b.permitSignature) {
      if (b.permitDeadline === undefined) throw bad("`permitDeadline` must accompany `permitSignature`");
      const sig = parseSignature(b.permitSignature as Hex);
      permit = { deadline: BigInt(b.permitDeadline), v: Number(sig.v ?? BigInt(27 + (sig.yParity ?? 0))), r: sig.r, s: sig.s };
    }
    const from = b.from && isAddress(b.from) ? getAddress(b.from) : leg.party;
    return {
      chainId: c.chainId,
      from,
      to: escrow,
      data: encodeFunctionData({ abi: BILATERAL_ESCROW_ABI, functionName: "fundFor", args: [id as Hex, termsTuple(leg.terms), leg.party, b.signature as Hex, permit] } as never),
      value: "0",
      summary: `Relay ${leg.party}'s ${leg.isBuyer ? "buyer" : "seller"} deposit (${leg.amount} base units of ${leg.token}). The sender pays gas only; tokens move from the party into escrow.${
        leg.settles ? " The other side is funded: this settles the trade atomically." : ""
      }`,
    };
  };

  /** Body {from, terms}: checks the terms open the deal on chain, then returns the unsigned call. */
  const prepare = async (c: Ctx, id: string, kind: "fund" | "refund"): Promise<PreparedTx> => {
    const b = (c.body ?? {}) as { from?: string; terms?: unknown };
    if (!b.from || !isAddress(b.from)) throw bad("`from` must be the caller's address");
    const parsed = EscrowTerms.safeParse(b.terms);
    if (!parsed.success) throw bad("`terms` must be BilateralEscrow.Terms with base-unit string amounts");
    const terms = parsed.data as Terms;
    const deal = await readDeal(c.chainId, id);
    if (hashTerms(terms) !== deal.termsHash) throw new ApiError(409, "TERMS_MISMATCH", "terms do not hash to this settlement");
    if (deal.closed) throw new ApiError(409, "CLOSED", "settlement is already closed");
    const from = getAddress(b.from);
    const args = [id as Hex, termsTuple(terms)] as const;
    const data = encodeFunctionData({ abi: BILATERAL_ESCROW_ABI, functionName: kind, args } as never);
    if (kind === "refund") {
      if (now() <= terms.deadline) throw new ApiError(409, "NOT_EXPIRED", `refund opens after the deadline (${terms.deadline})`);
      return { chainId: c.chainId, from, to: deal.escrow, data, value: "0", summary: "Return each deposit to whoever made it. Anyone may call this after the deadline." };
    }
    if (now() > terms.deadline) throw new ApiError(409, "PAST_DEADLINE", "funding deadline has passed; use refund");
    const isBuyer = from.toLowerCase() === terms.buyer.toLowerCase();
    if (!isBuyer && from.toLowerCase() !== terms.seller.toLowerCase()) throw new ApiError(403, "NOT_PARTY", "`from` is neither buyer nor seller");
    if (isBuyer ? deal.buyerFunded : deal.sellerFunded) throw new ApiError(409, "ALREADY_FUNDED", "this side is already funded");
    const token = getAddress(isBuyer ? terms.payToken : terms.deliverToken);
    const amount = isBuyer ? terms.payAmount : terms.deliverAmount;
    const settles = isBuyer ? deal.sellerFunded : deal.buyerFunded;
    return {
      chainId: c.chainId,
      from,
      to: deal.escrow,
      data,
      value: "0",
      summary: `Deposit ${amount} base units of ${token} as ${isBuyer ? "buyer" : "seller"}. ${
        settles ? "The other side is funded: this settles the trade atomically." : "Refundable to you after the deadline if the other side never funds."
      }`,
      approval: {
        token,
        spender: deal.escrow,
        amount,
        tx: { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [deal.escrow, BigInt(amount)] }) },
      },
    };
  };

  const agreementCall = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof AgreementError) throw bad(e.message);
      throw e;
    }
  };
  const engineFor = async (chainId: number) => {
    const c = await deps.agreements?.(chainId);
    if (!c) throw new ApiError(404, "NOT_DEPLOYED", `no AgreementEngine on chain ${chainId}`);
    return c;
  };
  const AgreementBody = z.object({
    payer: z.string(),
    payee: z.string(),
    asset: z.string(),
    amount: z.string().regex(/^\d+$/),
    deadline: z.number().int(),
    salt: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    conditions: z.array(z.object({ module: z.string().regex(/^0x[0-9a-fA-F]{40}$/), params: z.string().regex(/^0x([0-9a-fA-F]{2})*$/) })).min(1).max(16),
  });
  const agreementOf = (b: unknown): AgreementStruct => {
    const r = AgreementBody.safeParse((b as { agreement?: unknown })?.agreement);
    if (!r.success) throw bad("`agreement` must be the AgreementEngine.Agreement struct returned by POST /agreements");
    return { ...r.data, payer: getAddress(r.data.payer), payee: getAddress(r.data.payee), asset: getAddress(r.data.asset), salt: r.data.salt as Hex, conditions: r.data.conditions.map((x) => ({ module: getAddress(x.module), params: x.params as Hex })) };
  };
  const fromOf = (b: unknown) => {
    const f = (b as { from?: string })?.from;
    if (!f || !isAddress(f)) throw bad("`from` must be the caller's address");
    return getAddress(f);
  };
  const B32 = /^0x[0-9a-fA-F]{64}$/;
  const idOf = (id: string) => {
    if (!B32.test(id)) throw bad("agreement id must be bytes32 (the SettlementCreated id)");
    return id as Hex;
  };

  const simulate = async (c: Ctx, agent: string) => {
    if (!isAddress(agent)) throw bad("agent must be an address");
    const b = (c.body ?? {}) as {
      policy?: unknown;
      policySignature?: Hex;
      request?: ActionRequest;
      signature?: Hex;
      state?: PolicyState;
      account?: string;
    };
    const p = AgentPolicy.safeParse(b.policy);
    if (!p.success) throw bad(`policy: ${p.error.issues[0]?.message ?? "invalid"}`);
    const policy = p.data;
    if (policy.agentKey.toLowerCase() !== agent.toLowerCase()) throw bad("policy.agentKey does not match the path agent");
    if (!b.request || !b.signature) throw bad("`request` and its agent `signature` are required");
    const ph = policyHash(policy);
    // the policy only counts if its owner signed it
    const ownerSigned =
      !!b.policySignature &&
      (await verifyTypedData({
        ...POLICY_TYPED,
        address: policy.owner as Address,
        message: { ...policy, validAfter: BigInt(policy.validAfter), validUntil: BigInt(policy.validUntil) } as never,
        signature: b.policySignature,
      }).catch(() => false));
    if (!ownerSigned) throw new ApiError(401, "POLICY_NOT_SIGNED", "policySignature must be the owner's EIP-712 signature over the policy");
    let onchain: { account: Address; policyHash: Hex; matches: boolean; active: boolean } | undefined;
    if (b.account) {
      if (!isAddress(b.account)) throw bad("account must be an address");
      const s = await session(c.chainId, getAddress(b.account), getAddress(agent));
      onchain = { account: getAddress(b.account), policyHash: s.policyHash, matches: s.policyHash === ph, active: s.active };
    }
    const state: PolicyState = { spentTodayUsd: "0", openIntents: 0, ...(b.state ?? {}) };
    const decision = await evaluate(policy, b.request, b.signature, state);
    if (!decision.allowed)
      hub?.emit("policy.denied", c.chainId, { agent: getAddress(agent), action: b.request.action, step: decision.step, reason: decision.reason, policyHash: ph }, decision.requestDigest);
    return { dryRun: true, decision, onchain };
  };

  const session = async (chainId: number, account: Address, agent: Address) => {
    const client = deps.client(chainId);
    if (!client) throw new ApiError(404, "NOT_DEPLOYED", `no RPC for chain ${chainId}`);
    try {
      const [validAfter, validUntil, epoch, ph] = await client.readContract({ address: account, abi: AGENT_ACCOUNT_ABI, functionName: "sessions", args: [agent] });
      const t = now();
      return { validAfter, validUntil, epoch: epoch.toString(), policyHash: ph, active: ph !== `0x${"0".repeat(64)}` && t >= validAfter && t <= validUntil };
    } catch {
      throw new ApiError(404, "NOT_AGENT_ACCOUNT", `${account} is not an AgentAccount on chain ${chainId}`);
    }
  };

  const zk = async <T>(fn: (z: ZkPassConfig) => Promise<T>): Promise<T> => {
    if (!deps.zkpass) throw new ApiError(404, "NOT_CONFIGURED", "zkPass is not configured on this server");
    try {
      return await fn(deps.zkpass);
    } catch (e) {
      if (e instanceof ZkPassApiError) throw new ApiError(e.status, e.code, e.message);
      throw e;
    }
  };

  const routes: [method: string, pattern: string, h: Handler][] = [
    ["GET", "", async () => ({ version: API_VERSION, chains: deps.chainIds, docs: "docs/API_SPEC.md" })],
    ["GET", "markets", async (c) => deps.markets(c.chainId)],
    [
      "GET",
      "markets/:symbol",
      async (c, [sym]) => {
        const ms = deps.markets(c.chainId);
        const m = isAddress(sym!)
          ? ms.find((x) => x.tokenAddress.toLowerCase() === sym!.toLowerCase())
          : ms.filter((x) => x.symbol.toUpperCase() === sym!.toUpperCase());
        // a symbol is only a UX alias: if two tokens share it, make the caller pick by address
        if (Array.isArray(m) && m.length > 1) throw new ApiError(409, "AMBIGUOUS_SYMBOL", `${sym} matches ${m.length} tokens; use the token address`);
        const one = Array.isArray(m) ? m[0] : m;
        if (!one) throw new ApiError(404, "NOT_FOUND", `no market ${sym} on chain ${c.chainId}`);
        return one;
      },
    ],
    ["POST", "keys", async (c) => relayCall(() => deps.relay.registerKey(c.body))],
    [
      "GET",
      "keys/:owner",
      async (_c, [owner]) => {
        const k = deps.relay.getKey(owner!);
        if (!k) throw new ApiError(404, "NOT_FOUND", "no coordination key registered");
        return k;
      },
    ],
    [
      "POST",
      "rfqs",
      async (c) => {
        const r = await relayCall(() => deps.relay.openRfq(c.body));
        hub?.emit("intent.created", c.chainId, { rfqId: r.id, kind: "rfq", status: r.status }, r.id);
        return r;
      },
    ],
    ["GET", "rfqs", async (c) => inbox(c)],
    [
      "GET",
      "rfqs/:id",
      async (c, [id]) => {
        const item = (await inbox(c)).find((i) => i.rfq.id.toLowerCase() === id!.toLowerCase());
        if (!item) throw new ApiError(404, "NOT_FOUND", "rfq not found in your inbox");
        return item;
      },
    ],
    [
      "POST",
      "rfqs/:id/quotes",
      async (c, [id]) => {
        const q = (c.body as { quote?: { rfqId?: string } })?.quote;
        if (q?.rfqId?.toLowerCase() !== id!.toLowerCase()) throw bad("quote.rfqId does not match the path");
        const r = await relayCall(() => deps.relay.submitQuote(c.body));
        hub?.emit("quote.received", c.chainId, { rfqId: id, quoteId: r.quoteId, status: r.status }, r.quoteId);
        return r;
      },
    ],
    [
      "POST",
      "quotes/:id/accept",
      async (c, [id]) => {
        if ((c.body as { quoteId?: string })?.quoteId?.toLowerCase() !== id!.toLowerCase()) throw bad("quoteId does not match the path");
        const r = await relayCall(() => deps.relay.accept(c.body));
        hub?.emit("quote.accepted", c.chainId, { rfqId: (c.body as { rfqId: string }).rfqId, quoteId: id, status: r.status }, id!);
        return r;
      },
    ],
    [
      "POST",
      "quotes/:id/counter",
      async (c, [id]) => {
        const k = (c.body as { counter?: { quoteId?: string; rfqId?: string } })?.counter;
        if (k?.quoteId?.toLowerCase() !== id!.toLowerCase()) throw bad("counter.quoteId does not match the path");
        const r = await relayCall(() => deps.relay.counter(c.body));
        hub?.emit("quote.countered", c.chainId, { rfqId: k.rfqId, quoteId: id, counterId: r.counterId, status: r.status }, r.counterId);
        return r;
      },
    ],
    [
      "POST",
      "quotes/:id/revise",
      async (c, [id]) => {
        const b = c.body as { replaces?: string; quote?: { rfqId?: string } };
        if (b?.replaces?.toLowerCase() !== id!.toLowerCase()) throw bad("replaces does not match the path");
        const r = await relayCall(() => deps.relay.revise(c.body));
        hub?.emit("quote.received", c.chainId, { rfqId: b.quote?.rfqId, quoteId: r.quoteId, replaces: r.replaces, status: r.status }, r.quoteId);
        return r;
      },
    ],
    ["POST", "rfqs/:id/cancel", async (c) => relayCall(() => deps.relay.cancel(c.body))],
    ["POST", "rfqs/:id/settlement", async (c) => relayCall(() => deps.relay.linkSettlement(c.body))],
    ["GET", "settlements/:id", async (c, [id]) => readDeal(c.chainId, id!)],
    [
      "POST",
      "settlements/:id/proof-requirements",
      async (c, [id]) => {
        const b = (c.body ?? {}) as Record<string, unknown>;
        return zk((z) => zkpassPrepare(z, c.chainId, { ...b, binding: idOf(id!) }));
      },
    ],
    [
      "GET",
      "settlements/:id/proof-requirements",
      async (c, [id]) => {
        const q = new URLSearchParams(c.url.searchParams);
        q.set("binding", idOf(id!));
        return zk((z) => zkpassRequirement(z, deps.client(c.chainId), c.chainId, q));
      },
    ],
    ["POST", "settlements/:id/fund", async (c, [id]) => prepare(c, id!, "fund")],
    ["POST", "settlements/:id/gasless", async (c, [id]) => prepareGasless(c, id!)],
    ["POST", "settlements/:id/fund-for", async (c, [id]) => prepareFundFor(c, id!)],
    ["POST", "settlements/:id/refund", async (c, [id]) => prepare(c, id!, "refund")],
    [
      "GET",
      "agreements/templates",
      async (c) => {
        const ct = await deps.agreements?.(c.chainId);
        const live = new Set(ct ? availableTemplates(ct).map((t) => t.id) : []);
        return { templates: TEMPLATES.map(({ build: _b, needs: _n, ...t }) => ({ ...t, available: live.has(t.id) })) };
      },
    ],
    [
      "POST",
      "agreements",
      async (c) =>
        agreementCall(async () => {
          const ct = await engineFor(c.chainId);
          const salt = keccak256(stringToHex(`${now()}:${Math.random()}:${JSON.stringify(c.body)}`));
          return prepareAgreement(c.body as never, ct, c.chainId, now(), deps.client(c.chainId), salt);
        }),
    ],
    [
      "POST",
      "agreements/vesting",
      async (c) =>
        agreementCall(async () => {
          const ct = await engineFor(c.chainId);
          const salt = keccak256(stringToHex(`vesting:${now()}:${Math.random()}:${JSON.stringify(c.body)}`));
          return prepareVesting(c.body as never, ct, c.chainId, now(), deps.client(c.chainId), salt);
        }),
    ],
    [
      "POST",
      "agreements/:id/status",
      async (c, [id]) => {
        const ct = await engineFor(c.chainId);
        const client = deps.client(c.chainId);
        if (!client) throw new ApiError(404, "NOT_DEPLOYED", `no RPC for chain ${c.chainId}`);
        const r = await agreementStatus(client, ct, idOf(id!), agreementOf(c.body), now());
        if (!r.termsMatch) throw new ApiError(r.exists ? 409 : 404, r.exists ? "TERMS_MISMATCH" : "NOT_FOUND", r.exists ? "agreement does not hash to this id" : "no agreement with this id");
        return r;
      },
    ],
    [
      "POST",
      "agreements/:id/attest",
      async (c, [id]) => prepareAttest(await engineFor(c.chainId), c.chainId, idOf(id!), fromOf(c.body)),
    ],
    [
      "POST",
      "agreements/:id/object",
      async (c, [id]) => agreementCall(async () => prepareObject(await engineFor(c.chainId), c.chainId, idOf(id!), fromOf(c.body))),
    ],
    [
      "POST",
      "agreements/:id/trigger",
      async (c, [id]) => {
        const b = (c.body ?? {}) as { params?: unknown; roundId?: unknown };
        if (typeof b.params !== "string" || !/^0x([0-9a-fA-F]{2}){160}$/.test(b.params)) throw new ApiError(400, "BAD_REQUEST", "params must be the price condition's abi-encoded params (160 bytes)");
        const params = b.params as Hex;
        let roundId: bigint;
        if (b.roundId !== undefined) {
          if (!/^\d+$/.test(String(b.roundId))) throw new ApiError(400, "BAD_REQUEST", "roundId must be an integer");
          roundId = BigInt(String(b.roundId));
        } else {
          const client = deps.client(c.chainId);
          if (!client) throw new ApiError(404, "NOT_DEPLOYED", `no RPC for chain ${c.chainId}`);
          const feed = `0x${params.slice(26, 66)}` as Address;
          const [r] = (await client.readContract({ address: feed, abi: FEED_ABI, functionName: "latestRoundData" })) as readonly [bigint, ...unknown[]];
          roundId = r;
        }
        const step = await agreementCall(async () => prepareTrigger(await engineFor(c.chainId), c.chainId, idOf(id!), params, roundId, fromOf(c.body)));
        const sim = deps.client(c.chainId);
        if (sim) {
          // the contract reverts unless this round crossed the threshold, was fresh and came after creation:
          // refuse here instead of handing out a transaction that can only fail
          const ok = await sim.call({ account: step.from, to: step.to, data: step.data }).then(
            () => true,
            () => false,
          );
          if (!ok) throw new ApiError(409, "TRIGGER_NOT_MET", `feed round ${roundId} does not satisfy this price condition (threshold not crossed, stale, or before creation)`);
        }
        return step;
      },
    ],
    ...(["finalize", "refund"] as const).map(
      (kind) =>
        [
          "POST",
          `agreements/:id/${kind}`,
          async (c: Ctx, [id]: string[]) => {
            const ct = await engineFor(c.chainId);
            const a = agreementOf(c.body);
            const client = deps.client(c.chainId);
            if (client) {
              const st = await agreementStatus(client, ct, idOf(id!), a, now());
              if (!st.termsMatch) throw new ApiError(409, "TERMS_MISMATCH", "agreement does not hash to this id");
              if (st.closed) throw new ApiError(409, "CLOSED", "agreement is already closed");
              if (kind === "finalize" && !st.canFinalize) throw new ApiError(409, now() > a.deadline ? "PAST_DEADLINE" : "CONDITIONS_UNMET", now() > a.deadline ? "past the deadline; use refund" : "not every condition holds yet");
              if (kind === "refund" && !st.canRefund) throw new ApiError(409, "NOT_EXPIRED", `refund opens after the deadline (${a.deadline})`);
            }
            return prepareCall(ct, c.chainId, kind, idOf(id!), a, fromOf(c.body));
          },
        ] as [string, string, Handler],
    ),
    [
      "GET",
      "receipts/:id",
      async (c, [id]) => {
        const r = await deps.receipt(c.chainId, id!);
        if (!r.ok) throw new ApiError(r.status, r.status === 404 ? "NOT_FOUND" : "RECEIPT_ERROR", r.error);
        return r.receipt;
      },
    ],
    [
      "GET",
      "agents/:address/policy",
      async (c, [agent]) => {
        const account = c.url.searchParams.get("account") ?? "";
        if (!isAddress(agent!) || !isAddress(account)) throw bad("path agent and ?account= must be addresses");
        const s = await session(c.chainId, getAddress(account), getAddress(agent!));
        const token = c.url.searchParams.get("token");
        let remaining: { perCall: string; daily: string } | undefined;
        if (token && isAddress(token)) {
          const [perCall, daily] = await deps.client(c.chainId)!.readContract({ address: getAddress(account), abi: AGENT_ACCOUNT_ABI, functionName: "remainingToday", args: [getAddress(agent!), getAddress(token)] });
          remaining = { perCall: perCall.toString(), daily: daily.toString() };
        }
        return { agent: getAddress(agent!), account: getAddress(account), ...s, remaining };
      },
    ],
    ["POST", "agents/:address/simulate", async (c, [agent]) => simulate(c, agent!)],
    [
      "GET",
      "agents/:address/proof-policy",
      async (c, [agent]) => {
        if (!isAddress(agent!)) throw bad("agent must be an address");
        const account = c.url.searchParams.get("account") ?? "";
        if (!isAddress(account)) throw bad("?account= must be the AgentAccount address");
        const status = await zk((z) => zkpassStatus(z, c.chainId));
        const binding = c.url.searchParams.get("binding");
        let requirement = null;
        if (binding) {
          const q = new URLSearchParams(c.url.searchParams);
          q.set("binding", binding);
          requirement = await zk((z) => zkpassRequirement(z, deps.client(c.chainId), c.chainId, q));
        }
        return {
          provider: status.provider,
          agent: getAddress(agent!),
          account: getAddress(account),
          gate: status.modules.proofGatedAgentAuthority,
          requirement,
        };
      },
    ],
    ["GET", "proofs/providers", async (c) => ({ providers: deps.zkpass ? [await zk((z) => zkpassStatus(z, c.chainId))] : [] })],
    ["GET", "proofs/schemas", async () => ({ provider: "zkpass", appId: deps.zkpass?.appId ?? null, schemas: deps.zkpass?.schemas ?? [] })],
    [
      "POST",
      "proofs/zkpass/prepare",
      async (c) => {
        const r = await zk((z) => zkpassPrepare(z, c.chainId, c.body));
        if (r.ready)
          hub?.emit(
            "proof.requested",
            c.chainId,
            { provider: "zkpass", schemaId: r.schema.schemaId, subject: r.requirement.subject, binding: r.requirement.binding },
            `${r.schema.schemaId}:${r.requirement.subject}:${now()}`,
          );
        return r;
      },
    ],
    [
      "POST",
      "proofs/zkpass/verify",
      async (c) => {
        const r = await zk((z) => zkpassVerify(z, c.chainId, c.body, now()));
        // log-safe fields only: never the TransGate payload or public field values
        hub?.emit(r.receipt.result ? "proof.verified" : "proof.failed", c.chainId, { provider: "zkpass", proofId: r.proofId, schemaId: r.receipt.schemaId, subject: r.subject, reason: r.reason }, r.proofId);
        return r;
      },
    ],
    ["GET", "proofs/zkpass/requirement", async (c) => zk((z) => zkpassRequirement(z, deps.client(c.chainId), c.chainId, c.url.searchParams))],
    ["GET", "proofs/:id", async (c, [id]) => zk((z) => zkpassReceipt(z, deps.client(c.chainId), c.chainId, id!, c.url.searchParams, now()))],
    ["POST", "proofs/:id/consume", async (c, [id]) => zk((z) => zkpassConsume(z, deps.client(c.chainId), c.chainId, id!, c.body))],
    [
      "POST",
      "settlements/:id/proof-requirements/check",
      async (c, [id]) => {
        const r = await zk((z) => zkpassSettlementRequirements(z, deps.client(c.chainId), c.chainId, id!, agreementOf(c.body).conditions));
        if (r.requirements.length)
          hub?.emit(r.met ? "settlement.proof_requirement_met" : "settlement.proof_requirement_failed", c.chainId, { settlementId: r.settlementId, requirements: r.requirements.map((x) => ({ schemaId: x.schemaId, status: x.status })) }, `${r.settlementId}:${r.met}`);
        return r;
      },
    ],
    // AgentProofGate (proof-gated authority): read the gate, prepare the principal's grantSessionWithProof tx
    ["GET", "proof-gates/:gate", async (c, [gate]) => zk(() => zkpassAgentProofPolicy(deps.client(c.chainId), gate!))],
    ["POST", "proof-gates/:gate/session-with-proof", async (c, [gate]) => zk((z) => zkpassSessionWithProof(z, deps.client(c.chainId), c.chainId, gate!, c.body, now()))],
    [
      "POST",
      "webhooks",
      async (c) => {
        const { hub, owner } = needOwner(c);
        const b = (c.body ?? {}) as { url?: string; events?: string[] };
        // the secret is shown once, here; it signs every delivery
        return whCall(() => hub.subscribe(owner, String(b.url ?? ""), b.events as string[]));
      },
    ],
    ["GET", "webhooks", async (c) => { const { hub, owner } = needOwner(c); return hub.list(owner); }],
    [
      "DELETE",
      "webhooks/:id",
      async (c, [id]) => {
        const { hub, owner } = needOwner(c);
        if (!hub.remove(owner, id!)) throw new ApiError(404, "NOT_FOUND", "no such webhook");
        return { deleted: id };
      },
    ],
    [
      "GET",
      "webhooks/:id/deliveries",
      async (c, [id]) => {
        const { hub, owner } = needOwner(c);
        const d = hub.deliveries(owner, id!);
        if (!d) throw new ApiError(404, "NOT_FOUND", "no such webhook");
        return d;
      },
    ],
    [
      "POST",
      "webhooks/:id/test",
      async (c, [id]) => {
        const { hub, owner } = needOwner(c);
        if (!hub.deliveries(owner, id!)) throw new ApiError(404, "NOT_FOUND", "no such webhook");
        const eventId = hub.emit("webhook.test", c.chainId, { webhookId: id }, `${id}:${now()}:${Math.random()}`, id);
        await hub.flush();
        return { eventId, deliveries: hub.deliveries(owner, id!)?.filter((d) => d.eventId === eventId) };
      },
    ],
  ];

  const match = (method: string, path: string): { h: Handler; params: string[] } | ApiError => {
    const seg = path.split("/").filter(Boolean);
    let methodMiss = false;
    for (const [m, pat, h] of routes) {
      const ps = pat.split("/").filter(Boolean);
      if (ps.length !== seg.length) continue;
      const params: string[] = [];
      if (!ps.every((p, i) => (p.startsWith(":") ? (params.push(decodeURIComponent(seg[i]!)), true) : p === seg[i]))) continue;
      if (m === method) return { h, params };
      methodMiss = true;
    }
    const hit = Object.keys(NOT_IN_V1).find((k) => seg[0] === k || seg.at(-1) === k);
    if (hit) return new ApiError(501, "NOT_IN_V1", NOT_IN_V1[hit]!);
    return methodMiss ? new ApiError(405, "METHOD_NOT_ALLOWED", `${method} not allowed here`) : new ApiError(404, "NO_ROUTE", `no route ${method} /${seg.join("/")}`);
  };

  return async (req: Request): Promise<Response> => {
    try {
      const url = new URL(req.url);
      if (!url.pathname.startsWith(base)) throw new ApiError(404, "NO_ROUTE", "not an API v1 path");
      const r = match(req.method, url.pathname.slice(base.length));
      if (r instanceof ApiError) throw r;

      // API key (optional for reads, required for writes once keys are configured) + rate limit
      const presented = req.headers.get("x-api-key");
      const owner = presented ? deps.apiKeys?.[presented] : undefined;
      if (presented && !owner) throw new ApiError(401, "BAD_API_KEY", "unknown API key");
      if (deps.apiKeys && !owner && req.method !== "GET") throw new ApiError(401, "API_KEY_REQUIRED", "writes need an API key (x-api-key)");
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "anon";
      const left = owner ? limit(`k:${owner}`, deps.rateLimit?.keyed ?? 120) : limit(`ip:${ip}`, deps.rateLimit?.anonymous ?? 30);

      const rawChain = url.searchParams.get("chainId");
      const chainId = rawChain ? Number(rawChain) : deps.defaultChainId;
      if (!deps.chainIds.includes(chainId)) throw bad(`chain ${rawChain} is not served`, "UNSUPPORTED_CHAIN");

      let body: unknown;
      let text = "";
      if (req.method === "POST" || req.method === "DELETE") {
        text = await req.text();
        if (text.length > MAX_BODY) throw new ApiError(413, "TOO_LARGE", "request too large");
        try {
          body = text ? JSON.parse(text) : {};
        } catch {
          throw bad("body is not JSON");
        }
      }

      // Idempotency-Key: same key + same body replays the first response; same key + other body is refused.
      const key = req.method !== "GET" ? req.headers.get("idempotency-key") : null;
      const bodyHash = keccak256(stringToHex(`${req.method} ${url.pathname}${url.search}\n${text}`));
      if (key) {
        for (const [k, v] of idem) if (now() - v.at > IDEMPOTENCY_TTL) idem.delete(k);
        const prior = idem.get(`${owner ?? ""}|${key}`);
        if (prior) {
          if (prior.bodyHash !== bodyHash) throw new ApiError(422, "IDEMPOTENCY_CONFLICT", "Idempotency-Key reused with a different request");
          return json(prior.payload, prior.status, { "idempotent-replay": "true" });
        }
      }

      let status = 200;
      let payload: unknown;
      try {
        payload = await r.h({ req, url, chainId, body, owner }, r.params);
      } catch (e) {
        if (!(e instanceof ApiError) || !key) throw e;
        status = e.status;
        payload = { error: { code: e.code, message: e.message } };
      }
      if (key) idem.set(`${owner ?? ""}|${key}`, { at: now(), bodyHash, status, payload });
      void hub?.flush();
      return json(payload, status, left === undefined ? undefined : { "x-ratelimit-remaining": String(left) });
    } catch (e) {
      if (e instanceof ApiError) return fail(e);
      console.error("api v1", e);
      return fail(new ApiError(500, "INTERNAL", "internal error"));
    }
  };
}
