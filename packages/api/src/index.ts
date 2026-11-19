/**
 * @blackout/api — REST v1 (brief §11.4) as a framework-free Fetch handler: `(Request) => Promise<Response>`.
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
import { AgentPolicy, type BlackoutReceipt, type Market } from "@blackout/schemas";
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  stringToHex,
  verifyTypedData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

export const API_VERSION = "v1";

export type ReceiptLookup = { ok: true; receipt: BlackoutReceipt } | { ok: false; status: number; error: string };

export type ApiDeps = {
  relay: CoordinationRelay;
  defaultChainId: number;
  chainIds: number[];
  markets: (chainId: number) => Market[];
  /** T1 deployment for a chain, undefined if none. */
  escrow: (chainId: number) => Promise<Address | undefined>;
  client: (chainId: number) => PublicClient | undefined;
  receipt: (chainId: number, id: string) => Promise<ReceiptLookup>;
  now?: () => number;
  basePath?: string; // default "/api/v1"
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
  agreements: "agreements are created on chain via AgreementEngine; v1 exposes settlements and receipts",
  proofs: "proofs are generated client-side (@blackout/circuits); v1 does not accept witnesses",
  counter: "counter-quotes are not in v1; submit a new quote",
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

type Ctx = { req: Request; url: URL; chainId: number; body: unknown };
type Handler = (c: Ctx, params: string[]) => Promise<unknown>;

export function createApi(deps: ApiDeps): (req: Request) => Promise<Response> {
  const base = deps.basePath ?? "/api/v1";
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const idem = new Map<string, { at: number; bodyHash: Hex; status: number; payload: unknown }>();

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
    ["POST", "rfqs", async (c) => relayCall(() => deps.relay.openRfq(c.body))],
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
        return relayCall(() => deps.relay.submitQuote(c.body));
      },
    ],
    [
      "POST",
      "quotes/:id/accept",
      async (c, [id]) => {
        if ((c.body as { quoteId?: string })?.quoteId?.toLowerCase() !== id!.toLowerCase()) throw bad("quoteId does not match the path");
        return relayCall(() => deps.relay.accept(c.body));
      },
    ],
    ["POST", "rfqs/:id/cancel", async (c) => relayCall(() => deps.relay.cancel(c.body))],
    ["POST", "rfqs/:id/settlement", async (c) => relayCall(() => deps.relay.linkSettlement(c.body))],
    ["GET", "settlements/:id", async (c, [id]) => readDeal(c.chainId, id!)],
    ["POST", "settlements/:id/fund", async (c, [id]) => prepare(c, id!, "fund")],
    ["POST", "settlements/:id/refund", async (c, [id]) => prepare(c, id!, "refund")],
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

      const rawChain = url.searchParams.get("chainId");
      const chainId = rawChain ? Number(rawChain) : deps.defaultChainId;
      if (!deps.chainIds.includes(chainId)) throw bad(`chain ${rawChain} is not served`, "UNSUPPORTED_CHAIN");

      let body: unknown;
      let text = "";
      if (req.method === "POST") {
        text = await req.text();
        if (text.length > MAX_BODY) throw new ApiError(413, "TOO_LARGE", "request too large");
        try {
          body = text ? JSON.parse(text) : {};
        } catch {
          throw bad("body is not JSON");
        }
      }

      // Idempotency-Key: same key + same body replays the first response; same key + other body is refused.
      const key = req.method === "POST" ? req.headers.get("idempotency-key") : null;
      const bodyHash = keccak256(stringToHex(`${req.method} ${url.pathname}${url.search}\n${text}`));
      if (key) {
        for (const [k, v] of idem) if (now() - v.at > IDEMPOTENCY_TTL) idem.delete(k);
        const prior = idem.get(key);
        if (prior) {
          if (prior.bodyHash !== bodyHash) throw new ApiError(422, "IDEMPOTENCY_CONFLICT", "Idempotency-Key reused with a different request");
          return json(prior.payload, prior.status, { "idempotent-replay": "true" });
        }
      }

      let status = 200;
      let payload: unknown;
      try {
        payload = await r.h({ req, url, chainId, body }, r.params);
      } catch (e) {
        if (!(e instanceof ApiError) || !key) throw e;
        status = e.status;
        payload = { error: { code: e.code, message: e.message } };
      }
      if (key) idem.set(key, { at: now(), bodyHash, status, payload });
      return json(payload, status);
    } catch (e) {
      if (e instanceof ApiError) return fail(e);
      console.error("api v1", e);
      return fail(new ApiError(500, "INTERNAL", "internal error"));
    }
  };
}
