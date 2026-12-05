/**
 * BLACKOUT MCP server. The model chooses tools; it never chooses raw transactions.
 * Every state-changing tool:
 *   1. validates its input with a schema and the trade against the accepted RFQ (deterministic checks),
 *   2. runs the owner-signed policy through the policy engine (@blackout/agent-policy),
 *   3. simulates, and returns a human-readable risk summary,
 *   4. only then signs: coordination messages with the agent key, money movement only through
 *      AgentAccount.executeAsSession — the agent key never holds or approves funds itself.
 *      Exception: the optional shielded allowance (blackout_shielded_*), bounded by the note the owner sent to the
 *      agent's own shielded keys and by the owner's shielded policy (@blackout/shielded ShieldedAgent).
 * `dryRun: true` stops after step 3. `idempotencyKey` replays the first result for the same key.
 */
import { evaluate, policyHash, requestDigest, type ActionRequest, type AgentAction } from "@blackout/agent-policy";
import { hashTerms, type CoordinationKeyPair, type EscrowTerms, type QuoteBody, type RfqBody } from "@blackout/private-rfq";
import type { AgreementStruct, PreparedTx } from "@blackout/api";
import { Blackout, BlackoutApiError } from "@blackout/sdk";
import type { AgentPolicy } from "@blackout/schemas";
import type { ShieldedAgent, ShieldedAgentPlan, ShieldedWallet } from "@blackout/shielded";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  keccak256,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type WalletClient,
} from "viem";
import { z } from "zod";

export type McpContext = {
  sdk: Blackout;
  /** Agent session key: signs coordination messages and sends executeAsSession (pays gas only). */
  agent: LocalAccount;
  agentWallet: WalletClient;
  publicClient: PublicClient;
  coordinationKey: CoordinationKeyPair;
  /** AgentAccount that holds the funds and enforces the on-chain session. */
  account: Address;
  policy: AgentPolicy;
  policySignature: Hex;
  /** Settlement asset treated as USD 1:1 (e.g. USDG). */
  usd: { address: Address; decimals: number };
  now?: () => number;
  /**
   * Optional shielded allowance. The agent holds its OWN shielded keys and only the note allowance the owner sent
   * to it, so the on-chain worst case is that allowance. `agent.plan` applies the owner's shielded policy (asset,
   * payout addresses, per-call/daily caps, expiry) before any proof is generated; the host proves and sends.
   */
  shielded?: {
    agent: ShieldedAgent;
    sync: () => Promise<ShieldedWallet>;
    /** prove `plan` and send ShieldedVault.transact from the agent's gas key; returns the tx hash */
    send: (plan: ShieldedAgentPlan) => Promise<Hex>;
  };
};

const ACCOUNT_ABI = parseAbi([
  "function executeAsSession(address agent, address target, uint256 value, bytes data) returns (bytes)",
  "function sessions(address) view returns (uint48 validAfter, uint48 validUntil, uint64 epoch, bytes32 policyHash)",
  "function remainingToday(address agent, address token) view returns (uint256 perCall, uint256 daily)",
]);

/** Tools planned that v1 does not offer; they answer with a reason instead of being silently absent. */
const NOT_IN_V1: Record<string, string> = {
  blackout_get_price: "no price oracle in v1; quotes are the price discovery (get_quotes)",
  blackout_create_private_intent: "public/private intents are not in v1; use blackout_create_rfq",
  blackout_cancel_agreement: "agreements cannot be cancelled; they release when conditions hold or refund to the payer after the deadline (blackout_refund_agreement)",
  blackout_generate_funding_proof: "proofs are generated client-side with @blackout/circuits, not by the agent server",
  blackout_generate_authorization_proof: "proofs are generated client-side with @blackout/circuits, not by the agent server",
  blackout_verify_proof: "use blackout_get_receipt: receipts carry the verified proof ids",
  blackout_finalize_settlement: "T1 escrow settles atomically when the second side funds; there is nothing to finalize",
};

type Result = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const ok = (data: Record<string, unknown>): Result => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data });
const SETTLEMENT_CREATED = keccak256(new TextEncoder().encode("SettlementCreated(bytes32,address,bytes32)"));

const err = (code: string, message: string, extra: Record<string, unknown> = {}): Result => ({
  content: [{ type: "text", text: JSON.stringify({ error: code, message, ...extra }, null, 2) }],
  structuredContent: { error: code, message, ...extra },
  isError: true,
});

class Denied extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const B32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const Dec = z.string().regex(/^\d+(\.\d+)?$/, "decimal string, e.g. \"12.5\"");
const writeOpts = {
  dryRun: z.boolean().default(false).describe("simulate and explain only; nothing is signed or sent"),
  idempotencyKey: z.string().min(1).max(128).optional().describe("same key returns the first result instead of acting twice"),
};

export function createBlackoutMcp(ctx: McpContext): McpServer {
  const server = new McpServer({ name: "blackout", version: "0.1.0" });
  const now = ctx.now ?? (() => Math.floor(Date.now() / 1000));
  const pc = ctx.publicClient;
  const done = new Map<string, Result>();
  const accepted = new Map<string, { body: QuoteBody; rfq: RfqBody }>(); // rfqId -> accepted terms
  const myRfqs = new Map<string, RfqBody>(); // plaintext bodies the agent created
  let spent = { day: -1, usd: 0n };

  const decimals = async (token: Address) => Number(await pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }));
  const toUsd = (amount: bigint) => formatUnits(amount, ctx.usd.decimals);
  const spentToday = () => {
    const d = Math.floor(now() / 86400);
    if (spent.day !== d) spent = { day: d, usd: 0n };
    return spent;
  };

  /** Policy engine on the owner-signed policy. Throws Denied with the first failing step. */
  const gate = async (action: AgentAction, f: { market?: Address; contract?: Address; notional?: bigint }, idem: string) => {
    const openIntents = [...myRfqs.keys()].length - accepted.size;
    const req: ActionRequest = {
      action,
      agent: ctx.agent.address,
      market: f.market,
      contract: f.contract,
      notionalUsd: f.notional === undefined ? undefined : toUsd(f.notional),
      proofs: [],
      idempotencyKey: idem,
      at: now(),
    };
    const sig = await ctx.agent.signMessage({ message: { raw: requestDigest(req) } });
    const d = await evaluate(ctx.policy, req, sig, { spentTodayUsd: toUsd(spentToday().usd), openIntents });
    if (!d.allowed) throw new Denied("POLICY_DENIED", `policy denied ${action} at step "${d.step}": ${d.reason}`, { decision: d });
    return d;
  };

  /** Runs `fn` once per idempotency key; dry runs are never cached. */
  const once = async (key: string | undefined, dryRun: boolean, fn: () => Promise<Result>): Promise<Result> => {
    if (key && !dryRun && done.has(key)) return { ...done.get(key)!, structuredContent: { ...done.get(key)!.structuredContent, idempotentReplay: true } };
    let r: Result;
    try {
      r = await fn();
    } catch (e) {
      if (e instanceof Denied) r = err(e.code, e.message, e.extra);
      else if (e instanceof BlackoutApiError) r = err(e.code, e.message, { status: e.status });
      else throw e;
    }
    if (key && !dryRun) done.set(key, r);
    return r;
  };

  const tool = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    fn: (a: z.infer<z.ZodObject<S>>) => Promise<Result>,
    readOnly = false,
  ) =>
    (server.registerTool as (...a: unknown[]) => unknown)(
      name,
      { description, inputSchema: shape, annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly } },
      async (a: z.infer<z.ZodObject<S>>) => {
        try {
          return await fn(a);
        } catch (e) {
          if (e instanceof Denied) return err(e.code, e.message, e.extra);
          if (e instanceof BlackoutApiError) return err(e.code, e.message, { status: e.status });
          return err("INTERNAL", e instanceof Error ? e.message.split("\n")[0]! : String(e));
        }
      },
    );

  /** Deterministic check of a decrypted quote against what the agent asked for. */
  const checkQuote = (rfqId: string, q: QuoteBody, rfq: { side: string; marketAddress: string; settlementAsset: string }, body?: RfqBody) => {
    const t = q.terms;
    const problems: string[] = [];
    const mine = rfq.side === "BUY" ? t.buyer : t.seller;
    if (mine.toLowerCase() !== ctx.account.toLowerCase()) problems.push(`terms settle the agent side to ${mine}, not the AgentAccount ${ctx.account}`);
    if (t.deliverToken.toLowerCase() !== rfq.marketAddress.toLowerCase()) problems.push("deliverToken is not the RFQ market");
    if (t.payToken.toLowerCase() !== rfq.settlementAsset.toLowerCase()) problems.push("payToken is not the RFQ settlement asset");
    if (body) {
      if (t.deliverAmount !== body.size) problems.push(`deliverAmount ${t.deliverAmount} != requested size ${body.size}`);
      if (body.limitPayAmount && (rfq.side === "BUY" ? BigInt(t.payAmount) > BigInt(body.limitPayAmount) : BigInt(t.payAmount) < BigInt(body.limitPayAmount)))
        problems.push(`price ${t.payAmount} is outside the limit ${body.limitPayAmount}`);
    } else problems.push(`no local RFQ body for ${rfqId}: this agent did not create it`);
    if (t.deadline <= now() + 60) problems.push("settlement deadline is less than a minute away");
    return problems;
  };

  /** Send one call through AgentAccount.executeAsSession; simulate first. */
  const asSession = async (target: Address, data: Hex, send: boolean) => {
    const args = [ctx.agent.address, target, 0n, data] as const;
    await pc.simulateContract({ account: ctx.agent, address: ctx.account, abi: ACCOUNT_ABI, functionName: "executeAsSession", args });
    if (!send) return undefined;
    const hash = await ctx.agentWallet.writeContract({ account: ctx.agent, chain: ctx.agentWallet.chain, address: ctx.account, abi: ACCOUNT_ABI, functionName: "executeAsSession", args });
    const r = await pc.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Denied("REVERTED", `executeAsSession reverted (${hash})`);
    return hash;
  };

  // ── read tools ──

  // ── external proofs (zkPass): status and verification results only, never source data ──
  tool(
    "blackout_list_proof_schemas",
    "zkPass proof schemas BLACKOUT accepts, with the predicate each one proves, plus the honest per-chain status of the zkPass modules.",
    {},
    async () => ok({ ...(await ctx.sdk.proofs.schemas()), status: (await ctx.sdk.proofs.providers()).providers }),
    true,
  );
  tool(
    "blackout_verify_external_proof",
    "Check a zkPass TransGate result (from the user's browser) against a schema and wallet. Returns only status, predicate and proof id; the raw private value is never returned (rawValue is always null).",
    { schemaId: z.string().min(1).max(64), recipient: z.string().regex(/^0x[0-9a-fA-F]{40}$/), result: z.record(z.string(), z.unknown()), binding: B32.optional() },
    async ({ schemaId, recipient, result, binding }) => {
      const r = await ctx.sdk.proofs.zkpass.verify({ schemaId, recipient: recipient as Address, result: result as never, binding: binding as Hex | undefined });
      return ok({ provider: "zkpass", predicate: r.receipt.predicate, result: r.receipt.result, rawValue: null, proofId: r.proofId, reason: r.reason, registerTx: r.registerTx });
    },
    true,
  );
  tool(
    "blackout_get_proof_requirement",
    "Is a zkPass proof requirement met on chain right now for an agreement (or gate grant) binding? Also returns the agreement condition params.",
    { binding: B32, schemaId: z.string().min(1).max(64), subject: z.string().regex(/^0x[0-9a-fA-F]{40}$/), maxAge: z.number().int().min(0).optional() },
    async ({ binding, schemaId, subject, maxAge }) => ok(await ctx.sdk.proofs.zkpass.requirement({ binding: binding as Hex, schemaId, subject: subject as Address, maxAge })),
    true,
  );
  tool(
    "blackout_prepare_zkpass_proof",
    "Preflight a zkPass proof: validates the schema, returns the exact TransGate launch arguments when the server has a DevHub app id, the verify call, and the agreement condition params. Never issues a proof or sees source data.",
    { schemaId: z.string().min(1).max(64), subject: Addr, binding: B32.optional(), maxAgeSeconds: z.number().int().min(0).max(2_592_000).optional() },
    async ({ schemaId, subject, binding, maxAgeSeconds }) =>
      ok(
        await ctx.sdk.proofs.zkpass.prepare({
          schemaId,
          subject: subject as Address,
          binding: binding as Hex | undefined,
          maxAgeSeconds,
        }),
      ),
    true,
  );
  tool(
    "blackout_get_agent_proof_policy",
    "zkPass proof-gated authority status for an AgentAccount, plus the on-chain requirement when a gate binding is provided.",
    {
      agent: Addr,
      account: Addr,
      binding: B32.optional(),
      schemaId: z.string().min(1).max(64).optional(),
      subject: Addr.optional(),
      maxAge: z.number().int().min(0).optional(),
    },
    async ({ agent, account, binding, schemaId, subject, maxAge }) => {
      if (binding && (!schemaId || !subject)) throw new Denied("BAD_REQUEST", "binding also needs schemaId and subject");
      const q =
        binding && schemaId && subject
          ? { binding: binding as Hex, schemaId, subject: subject as Address, maxAge }
          : undefined;
      return ok(await ctx.sdk.agents.proofPolicy(agent as Address, account as Address, q));
    },
    true,
  );

  tool(
    "blackout_get_proof_receipt",
    "One on-chain zkPass receipt (ExternalProofRegistry) by id: subject, schema, freshness (Fresh / Expiring Soon / Expired / Consumed). Ids and hashes only; rawValue is always null.",
    { receiptId: B32, maxAge: z.number().int().min(0).optional() },
    async ({ receiptId, maxAge }) => ok(await ctx.sdk.proofs.get(receiptId as Hex, maxAge)),
    true,
  );
  tool(
    "blackout_check_settlement_proofs",
    "Check every zkPass requirement of an agreement on chain (VERIFIED / REQUIRED). Pass the agreement struct returned when it was created.",
    { settlementId: B32, agreement: z.record(z.string(), z.unknown()) },
    async ({ settlementId, agreement }) => ok(await ctx.sdk.proofs.settlementRequirements(settlementId as Hex, agreement as never)),
    true,
  );
  tool(
    "blackout_request_proof_gated_session",
    "Prepare (never send) the principal's AgentProofGate.grantSessionWithProof tx for this agent key. The human principal signs it in their wallet; the gate verifies the zkPass proof on chain and the AgentAccount caps still apply. The agent cannot grant itself authority.",
    {
      gate: Addr,
      principal: Addr,
      result: z.record(z.string(), z.unknown()),
      policyHash: B32,
      calls: z.array(z.object({ target: Addr, selector: z.string().regex(/^0x[0-9a-fA-F]{8}$/) })).min(1).max(16),
      limits: z.array(z.object({ token: Addr, perCall: z.string().regex(/^\d+$/), daily: z.string().regex(/^\d+$/) })).min(1).max(8),
      validUntil: z.number().int().optional(),
    },
    async ({ gate, principal, result, policyHash, calls, limits, validUntil }) => {
      const tx = await ctx.sdk.proofs.prepareSessionWithProof(gate as Address, {
        from: principal as Address,
        agent: ctx.agent.address,
        result: result as never,
        policyHash: policyHash as Hex,
        calls: calls as { target: Address; selector: Hex }[],
        limits: limits as { token: Address; perCall: string; daily: string }[],
        validUntil,
      });
      return ok({ unsigned: true, signer: tx.from, tx: { to: tx.to, data: tx.data, value: tx.value }, summary: tx.summary, proofId: tx.proofId });
    },
    true,
  );

  tool("blackout_get_markets", "List Stock Token markets on the configured chain.", {}, async () => ok({ markets: await ctx.sdk.markets.list() }), true);
  tool("blackout_get_market", "One market by token address (preferred) or symbol.", { market: z.string().min(1) }, async ({ market }) => ok({ market: await ctx.sdk.markets.get(market) }), true);

  tool(
    "blackout_list_rfqs",
    "RFQs this agent made or was invited to (public state only; no sizes or prices).",
    {},
    async () => ok({ rfqs: (await ctx.sdk.rfq.inbox()).map((i) => ({ id: i.rfq.id, role: i.role, market: i.rfq.marketAddress, side: i.rfq.side, status: i.rfq.status, quotes: i.quotes.length, settlementId: i.settlementId })) }),
    true,
  );
  tool(
    "blackout_get_rfq_status",
    "Status of one RFQ, with the plaintext size/limit if this agent created it or was invited.",
    { rfqId: B32 },
    async ({ rfqId }) => {
      const i = await ctx.sdk.rfq.get(rfqId as Hex);
      const body = myRfqs.get(rfqId.toLowerCase()) ?? (i.role === "invitee" ? (await ctx.sdk.rfq.openInvitation(rfqId as Hex)).body : undefined);
      return ok({ id: i.rfq.id, role: i.role, status: i.rfq.status, side: i.rfq.side, market: i.rfq.marketAddress, expiresAt: i.rfq.expiresAt, quotes: i.quotes.length, acceptedQuoteId: i.acceptedQuoteId, settlementId: i.settlementId, size: body?.size, limitPayAmount: body?.limitPayAmount, note: body?.note });
    },
    true,
  );
  tool(
    "blackout_get_quotes",
    "Decrypt quotes on an RFQ this agent created and check each against the request (size, limit, settlement account).",
    { rfqId: B32 },
    async ({ rfqId }) => {
      const item = await ctx.sdk.rfq.get(rfqId as Hex);
      const body = myRfqs.get(rfqId.toLowerCase());
      const quotes = (await ctx.sdk.rfq.getQuotes(rfqId as Hex)).map(({ quote, body: q }) => {
        const replaced = item.replaced.some((x) => x.toLowerCase() === quote.quoteId.toLowerCase());
        const problems = [...checkQuote(rfqId, q, item.rfq, body), ...(replaced ? ["replaced by a newer quote from the same sender"] : [])];
        return { quoteId: quote.quoteId, from: quote.sender, payAmount: q.terms.payAmount, deliverAmount: q.terms.deliverAmount, deadline: q.terms.deadline, replaced, acceptable: problems.length === 0, problems };
      });
      return ok({ rfqId, quotes });
    },
    true,
  );
  tool("blackout_get_receipt", "Public settlement receipt (no size or price).", { settlementId: B32 }, async ({ settlementId }) => ok({ receipt: await ctx.sdk.receipts.get(settlementId as Hex) }), true);
  tool(
    "blackout_get_agent_policy",
    "The owner-signed policy this agent runs under, the on-chain session it maps to, and today's remaining limits.",
    {},
    async () => {
      const [, validUntil, , onchainHash] = await pc.readContract({ address: ctx.account, abi: ACCOUNT_ABI, functionName: "sessions", args: [ctx.agent.address] });
      const [perCall, daily] = await pc.readContract({ address: ctx.account, abi: ACCOUNT_ABI, functionName: "remainingToday", args: [ctx.agent.address, ctx.usd.address] });
      const ph = policyHash(ctx.policy);
      return ok({
        policy: ctx.policy,
        policyHash: ph,
        account: ctx.account,
        onchain: { policyHash: onchainHash, matches: onchainHash === ph, validUntil, remainingPerCallUsd: toUsd(perCall), remainingDailyUsd: toUsd(daily) },
        spentTodayUsd: toUsd(spentToday().usd),
      });
    },
    true,
  );
  tool(
    "blackout_simulate_action",
    "Dry-run the policy engine for an action without doing it.",
    { action: z.enum(["CREATE_RFQ", "QUOTE", "ACCEPT", "FUND", "REFUND", "WITHDRAW", "CREATE_INTENT", "COUNTER", "GENERATE_PROOF", "SETTLE"]), market: Addr.optional(), contract: Addr.optional(), notionalUsd: Dec.optional() },
    async (a) => {
      try {
        const d = await gate(a.action, { market: a.market as Address, contract: a.contract as Address, notional: a.notionalUsd ? parseUnits(a.notionalUsd, ctx.usd.decimals) : undefined }, `sim-${now()}`);
        return ok({ dryRun: true, allowed: true, decision: d });
      } catch (e) {
        if (e instanceof Denied) return ok({ dryRun: true, allowed: false, ...e.extra });
        throw e;
      }
    },
    true,
  );

  // ── coordination (signed by the agent key; no funds move) ──

  tool(
    "blackout_create_rfq",
    "Open a private RFQ to invited counterparties. Size and limit are encrypted; terms will settle from the AgentAccount.",
    {
      market: Addr.describe("Stock Token address"),
      side: z.enum(["BUY", "SELL"]),
      size: Dec.describe("token units, e.g. \"5\""),
      limitPrice: Dec.describe("worst total in the settlement asset (max for BUY, min for SELL), e.g. \"900\""),
      invitees: z.array(Addr).min(1).max(20),
      ttlSeconds: z.number().int().min(60).max(86400).default(600),
      ...writeOpts,
    },
    (a) =>
      once(a.idempotencyKey, a.dryRun, async () => {
        const market = getAddress(a.market);
        const size = parseUnits(a.size, await decimals(market));
        const limit = parseUnits(a.limitPrice, ctx.usd.decimals);
        const d = await gate("CREATE_RFQ", { market, notional: limit }, a.idempotencyKey ?? `rfq-${now()}`);
        const risk = `Ask ${a.invitees.length} counterparties to ${a.side === "BUY" ? "sell you" : "buy"} ${a.size} of ${market} for at most ${a.limitPrice} (settlement asset). Only invitees can read size/limit. Nothing is funded yet.`;
        if (a.dryRun) return ok({ dryRun: true, wouldDo: "create_rfq", risk, decision: d });
        const { rfqId, status, body } = await ctx.sdk.rfq.open({
          market,
          side: a.side,
          size,
          limitPayAmount: limit,
          settlementAsset: ctx.usd.address,
          ttlSeconds: a.ttlSeconds,
          invitees: a.invitees.map((x) => getAddress(x)),
          note: `settle-to:${ctx.account}`,
        });
        myRfqs.set(rfqId.toLowerCase(), body);
        return ok({ rfqId, status, risk, settlesFrom: ctx.account });
      }),
  );

  tool(
    "blackout_submit_quote",
    "Quote on an RFQ this agent was invited to. v1: dryRun only (policy check + risk); live quoting from an AgentAccount comes later.",
    { rfqId: B32, price: Dec.describe("total in the settlement asset for the full size"), settleWithinSeconds: z.number().int().min(300).max(86400).default(3600), ...writeOpts },
    (a) =>
      once(a.idempotencyKey, a.dryRun, async () => {
        const { item, body } = await ctx.sdk.rfq.openInvitation(a.rfqId as Hex);
        const pay = parseUnits(a.price, ctx.usd.decimals);
        const d = await gate("QUOTE", { market: item.rfq.marketAddress as Address, notional: pay }, a.idempotencyKey ?? `q-${now()}`);
        const risk = `Offer to ${item.rfq.side === "BUY" ? "sell" : "buy"} ${body.size} base units for ${a.price}. Binding only once the maker accepts and both sides fund.`;
        if (a.dryRun) return ok({ dryRun: true, wouldDo: "submit_quote", risk, decision: d });
        throw new Denied("NOT_SUPPORTED", "quoting from an AgentAccount needs the counterparty to place it on the quoter side; v1 agents quote as makers only");
      }),
  );

  tool(
    "blackout_accept_quote",
    "Accept a quote on this agent's RFQ after deterministic checks (size, limit, settlement account) and policy.",
    { rfqId: B32, quoteId: B32, ...writeOpts },
    (a) =>
      once(a.idempotencyKey, a.dryRun, async () => {
        const item = await ctx.sdk.rfq.get(a.rfqId as Hex);
        const body = myRfqs.get(a.rfqId.toLowerCase());
        const q = (await ctx.sdk.rfq.getQuotes(a.rfqId as Hex)).find((x) => x.quote.quoteId.toLowerCase() === a.quoteId.toLowerCase());
        if (!q) throw new Denied("NOT_FOUND", "no such quote on this RFQ");
        const problems = checkQuote(a.rfqId, q.body, item.rfq, body);
        if (problems.length) throw new Denied("QUOTE_REJECTED", "quote fails deterministic checks", { problems });
        const pay = BigInt(q.body.terms.payAmount);
        const d = await gate("ACCEPT", { market: item.rfq.marketAddress as Address, notional: pay }, a.idempotencyKey ?? `acc-${now()}`);
        const risk = `Commit to ${item.rfq.side} ${q.body.terms.deliverAmount} base units for ${toUsd(pay)} with ${q.quote.sender}, settling from ${ctx.account} by ${new Date(q.body.terms.deadline * 1000).toISOString()}. No funds move until blackout_fund_settlement.`;
        if (a.dryRun) return ok({ dryRun: true, wouldDo: "accept_quote", risk, termsHash: hashTerms(q.body.terms), decision: d });
        const r = await ctx.sdk.rfq.accept(a.rfqId as Hex, q);
        accepted.set(a.rfqId.toLowerCase(), { body: q.body, rfq: body! });
        return ok({ status: r.status, termsHash: hashTerms(q.body.terms), terms: q.body.terms, risk });
      }),
  );

  tool(
    "blackout_counter_quote",
    "Counter one quote on this agent's RFQ with a total price for the full size. Encrypted to the quoter; the relay never sees the price. Nothing is binding until the quoter revises and the agent accepts.",
    { rfqId: B32, quoteId: B32, price: Dec.describe("total in the settlement asset for the full size"), validForSeconds: z.number().int().min(30).max(3600).default(300), note: z.string().max(280).optional(), ...writeOpts },
    (a) =>
      once(a.idempotencyKey, a.dryRun, async () => {
        const item = await ctx.sdk.rfq.get(a.rfqId as Hex);
        if (item.role !== "maker") throw new Denied("NOT_MAKER", "only the RFQ creator can counter");
        const body = myRfqs.get(a.rfqId.toLowerCase());
        const q = (await ctx.sdk.rfq.getQuotes(a.rfqId as Hex)).find((x) => x.quote.quoteId.toLowerCase() === a.quoteId.toLowerCase());
        if (!q) throw new Denied("NOT_FOUND", "no such quote on this RFQ");
        const pay = parseUnits(a.price, ctx.usd.decimals);
        if (body?.limitPayAmount && (item.rfq.side === "BUY" ? pay > BigInt(body.limitPayAmount) : pay < BigInt(body.limitPayAmount)))
          throw new Denied("OUTSIDE_LIMIT", `counter ${a.price} is outside this agent's own limit`);
        const d = await gate("COUNTER", { market: item.rfq.marketAddress as Address, notional: pay }, a.idempotencyKey ?? `ctr-${now()}`);
        const risk = `Propose ${toUsd(pay)} (was ${toUsd(BigInt(q.body.terms.payAmount))}) to ${q.quote.sender} for ${q.body.terms.deliverAmount} base units. Not binding.`;
        if (a.dryRun) return ok({ dryRun: true, wouldDo: "counter_quote", risk, decision: d });
        const r = await ctx.sdk.rfq.counter(q, pay, { validFor: a.validForSeconds, note: a.note });
        return ok({ counterId: r.counterId, status: r.status, risk });
      }),
  );

  tool(
    "blackout_get_counters",
    "Decrypt counter prices the maker sent on quotes from this agent.",
    { rfqId: B32 },
    async ({ rfqId }) => {
      const cs = await ctx.sdk.rfq.getCounters(rfqId as Hex);
      return ok({ rfqId, counters: cs.map(({ counter, body }) => ({ counterId: counter.counterId, quoteId: counter.quoteId, price: toUsd(BigInt(body.payAmount)), payAmount: body.payAmount, note: body.note, expiresAt: counter.expiresAt })) });
    },
    true,
  );

  tool(
    "blackout_revise_quote",
    "Replace one of this agent's quotes with a new total price (e.g. to meet a counter). v1: dryRun only, like submit_quote.",
    { rfqId: B32, quoteId: B32, price: Dec, ...writeOpts },
    (a) =>
      once(a.idempotencyKey, a.dryRun, async () => {
        const { item } = await ctx.sdk.rfq.openInvitation(a.rfqId as Hex);
        if (!item.quotes.some((q) => q.quoteId.toLowerCase() === a.quoteId.toLowerCase())) throw new Denied("NOT_FOUND", "no quote of this agent with that id");
        const pay = parseUnits(a.price, ctx.usd.decimals);
        const d = await gate("QUOTE", { market: item.rfq.marketAddress as Address, notional: pay }, a.idempotencyKey ?? `rev-${now()}`);
        const risk = `Replace quote ${a.quoteId} with ${a.price}. The old quote can no longer be accepted.`;
        if (a.dryRun) return ok({ dryRun: true, wouldDo: "revise_quote", risk, decision: d });
        throw new Denied("NOT_SUPPORTED", "quoting from an AgentAccount is dry-run only in v1 (see blackout_submit_quote)");
      }),
  );

  // ── money movement: only through the AgentAccount session ──

  const settle = (kind: "fund" | "refund") => async (a: { rfqId: string; dryRun: boolean; idempotencyKey?: string }) =>
    once(a.idempotencyKey, a.dryRun, async () => {
      const acc = accepted.get(a.rfqId.toLowerCase());
      if (!acc) throw new Denied("NOT_ACCEPTED", "this agent has no accepted quote for that RFQ");
      const item = await ctx.sdk.rfq.get(a.rfqId as Hex);
      if (!item.settlementId) throw new Denied("NO_SETTLEMENT", "the counterparty has not opened the escrow deal yet (no settlementId linked)");
      const terms: EscrowTerms = acc.body.terms;
      const tx = kind === "fund" ? await ctx.sdk.settlement.prepareFund(item.settlementId, terms, ctx.account) : await ctx.sdk.settlement.prepareRefund(item.settlementId, terms, ctx.account);
      const pay = BigInt(terms.payAmount);
      const d = await gate(kind === "fund" ? "FUND" : "REFUND", { market: terms.deliverToken as Address, contract: tx.to, notional: kind === "fund" ? pay : undefined }, a.idempotencyKey ?? `${kind}-${now()}`);
      const [perCall, daily] = await pc.readContract({ address: ctx.account, abi: ACCOUNT_ABI, functionName: "remainingToday", args: [ctx.agent.address, ctx.usd.address] });
      if (kind === "fund" && tx.approval && (BigInt(tx.approval.amount) > perCall || BigInt(tx.approval.amount) > daily))
        throw new Denied("ONCHAIN_LIMIT", `on-chain session allows ${toUsd(perCall)} per call / ${toUsd(daily)} left today`);
      const calls: { step: string; target: Address; data: Hex }[] = [];
      if (tx.approval) {
        const allowance = await pc.readContract({ address: tx.approval.token, abi: erc20Abi, functionName: "allowance", args: [ctx.account, tx.approval.spender] });
        if (allowance < BigInt(tx.approval.amount))
          calls.push({ step: "approve", target: tx.approval.token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [tx.approval.spender, BigInt(tx.approval.amount)] }) });
      }
      calls.push({ step: kind, target: tx.to, data: tx.data });
      // simulate the first call now; later calls depend on it and are simulated just before they are sent
      await asSession(calls[0]!.target, calls[0]!.data, false);
      const plan = calls.map((c) => `${c.step} -> ${c.target}`);
      if (a.dryRun) return ok({ dryRun: true, wouldDo: kind, risk: tx.summary, via: `AgentAccount ${ctx.account}.executeAsSession`, plan, decision: d });
      const hashes: Hex[] = [];
      for (const c of calls) hashes.push((await asSession(c.target, c.data, true))!);
      if (kind === "fund") spentToday().usd += pay;
      const deal = await ctx.sdk.settlement.get(item.settlementId);
      return ok({ settlementId: item.settlementId, status: deal.status, hashes, risk: tx.summary });
    });

  // ── programmable agreements: compile on the API, lock funds only through the AgentAccount session ──

  const agreements = new Map<string, AgreementStruct>(); // agreementId -> struct this agent created
  tool("blackout_agreement_templates", "List programmable-agreement templates (arbiter escrow, milestone, panel, time lock, ...).", {}, async () => ok(await ctx.sdk.agreements.templates()), true);

  tool(
    "blackout_create_agreement",
    "Lock funds from the AgentAccount in an AgreementEngine agreement built from a template. Released to the payee when the conditions hold; refundable to the AgentAccount after the deadline.",
    {
      template: z.string(),
      params: z.record(z.string(), z.unknown()).default({}),
      payee: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      amount: Dec.describe("amount in the settlement asset"),
      expiresInHours: z.number().min(1).max(24 * 30).default(72),
      ...writeOpts,
    },
    (a) =>
      once(a.idempotencyKey, a.dryRun, async () => {
        const amount = parseUnits(a.amount, ctx.usd.decimals);
        const deadline = now() + Math.round(a.expiresInHours * 3600);
        const p = await ctx.sdk.agreements.prepare({ template: a.template, params: a.params, payer: ctx.account, payee: a.payee as Address, asset: ctx.usd.address, amount, deadline });
        const [approve, create] = p.steps as [PreparedTx, PreparedTx];
        // the locked asset must itself be an allowed market in the owner-signed policy
        const d = await gate("FUND", { market: ctx.usd.address, contract: p.engine, notional: amount }, a.idempotencyKey ?? `agr-${now()}`);
        const [perCall, daily] = await pc.readContract({ address: ctx.account, abi: ACCOUNT_ABI, functionName: "remainingToday", args: [ctx.agent.address, ctx.usd.address] });
        if (amount > perCall || amount > daily) throw new Denied("ONCHAIN_LIMIT", `on-chain session allows ${toUsd(perCall)} per call / ${toUsd(daily)} left today`);
        await asSession(approve.to, approve.data, false);
        const plan = [`approve -> ${approve.to}`, `create -> ${create.to}`];
        if (a.dryRun) return ok({ dryRun: true, wouldDo: "create_agreement", risk: create.summary, termsHash: p.termsHash, via: `AgentAccount ${ctx.account}.executeAsSession`, plan, decision: d });
        const hashes: Hex[] = [(await asSession(approve.to, approve.data, true))!];
        hashes.push((await asSession(create.to, create.data, true))!);
        const r = await pc.waitForTransactionReceipt({ hash: hashes[1]! });
        const id = r.logs.find((l) => l.topics[0] === SETTLEMENT_CREATED)?.topics[1] as Hex | undefined;
        if (!id) throw new Denied("NO_ID", "agreement created but no SettlementCreated log found");
        spentToday().usd += amount;
        agreements.set(id.toLowerCase(), p.agreement);
        return ok({ agreementId: id, termsHash: p.termsHash, agreement: p.agreement, hashes, risk: create.summary });
      }),
  );

  tool(
    "blackout_get_agreement",
    "Live state of an agreement this agent created: each condition met or not, and whether it can be finalized or refunded now.",
    { agreementId: B32 },
    async ({ agreementId }) => {
      const ag = agreements.get(agreementId.toLowerCase());
      if (!ag) return err("NOT_FOUND", "this agent did not create that agreement in this session (the struct is needed to read it)");
      return ok({ ...(await ctx.sdk.agreements.status(agreementId as Hex, ag)), agreement: ag });
    },
    true,
  );

  tool(
    "blackout_refund_agreement",
    "After the deadline, return an agreement's locked funds to the AgentAccount. Anyone may send it; this sends from the agent's session.",
    { agreementId: B32, ...writeOpts },
    (a) =>
      once(a.idempotencyKey, a.dryRun, async () => {
        const ag = agreements.get(a.agreementId.toLowerCase());
        if (!ag) throw new Denied("NOT_FOUND", "this agent did not create that agreement in this session");
        const tx = await ctx.sdk.agreements.prepareRefund(a.agreementId as Hex, ag, ctx.account);
        const d = await gate("REFUND", { contract: tx.to }, a.idempotencyKey ?? `agr-ref-${now()}`);
        await asSession(tx.to, tx.data, false);
        if (a.dryRun) return ok({ dryRun: true, wouldDo: "refund_agreement", risk: tx.summary, decision: d });
        return ok({ hash: await asSession(tx.to, tx.data, true), risk: tx.summary });
      }),
  );

  tool("blackout_fund_settlement", "Fund this agent's side of an accepted RFQ's escrow from the AgentAccount (approve + fund via session).", { rfqId: B32, ...writeOpts }, settle("fund"));
  tool("blackout_refund", "After the deadline, return deposits of an accepted RFQ's escrow.", { rfqId: B32, ...writeOpts }, settle("refund"));

  const shieldedSpend = (s: Parameters<ShieldedAgent["plan"]>[1], dryRun: boolean) => async () => {
    const sh = ctx.shielded;
    if (!sh) throw new Denied("NOT_CONFIGURED", "no shielded allowance was given to this agent");
    const at = now();
    let plan: ShieldedAgentPlan;
    try {
      plan = sh.agent.plan(await sh.sync(), s, at);
    } catch (e) {
      const reason = (e as { reason?: string }).reason;
      if (reason) throw new Denied("POLICY_DENIED", `shielded policy denied ${s.kind}: ${reason}`, { reason });
      throw e;
    }
    const wouldDo = s.kind === "return" ? `privately return ${s.amount} to the owner` : `pay ${s.amount} out of the vault to ${s.recipient}`;
    if (dryRun) return ok({ dryRun: true, wouldDo, inputs: plan.inputs.length });
    const hash = await sh.send(plan);
    sh.agent.record(s, at);
    return ok({ hash, did: wouldDo });
  };

  tool(
    "blackout_shielded_balance",
    "This agent's shielded allowance: balance, today's spend against the owner's caps, payout addresses and expiry.",
    {},
    async () => {
      const sh = ctx.shielded;
      if (!sh) return err("NOT_CONFIGURED", "no shielded allowance was given to this agent");
      const p = sh.agent.policy;
      const d = Math.floor(now() / 86400);
      const spentToday = sh.agent.ledger.day === d ? sh.agent.ledger.spent : 0n;
      return ok({
        asset: p.asset,
        balance: (await sh.sync()).balance(BigInt(p.asset)).toString(),
        perCall: p.perCall.toString(),
        daily: p.daily.toString(),
        spentToday: spentToday.toString(),
        payoutTo: p.withdrawTo,
        validUntil: p.validUntil,
        expired: now() > p.validUntil,
      });
    },
    true,
  );

  tool(
    "blackout_shielded_move",
    "Move from the shielded allowance: 'to_account' pays out to an owner-listed address (default the AgentAccount, e.g. to fund an escrow); 'return_to_owner' privately sends funds back to the owner. Amounts are base units.",
    {
      kind: z.enum(["to_account", "return_to_owner"]),
      amount: z.string().regex(/^\d+$/, "base units, integer string"),
      recipient: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().describe("payout address; must be on the owner's list (default: the AgentAccount)"),
      ...writeOpts,
    },
    (a) =>
      once(
        a.idempotencyKey,
        a.dryRun,
        shieldedSpend(
          a.kind === "return_to_owner"
            ? { kind: "return", amount: BigInt(a.amount) }
            : { kind: "withdraw", amount: BigInt(a.amount), recipient: getAddress(a.recipient ?? ctx.account) },
          a.dryRun,
        ),
      ),
  );

  for (const [name, why] of Object.entries(NOT_IN_V1)) tool(name, `Not available in v1: ${why}.`, {}, async () => err("NOT_IN_V1", why), true);

  return server;
}
