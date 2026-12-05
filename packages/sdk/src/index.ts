/**
 * @blackout/sdk — TypeScript client for BLACKOUT.
 *
 *   const blackout = new Blackout({ baseUrl, chainId, signer, walletClient, publicClient });
 *   const nvda = await blackout.markets.get("NVDA");
 *   const { rfqId, body } = await blackout.rfq.open({ market: nvda.tokenAddress, side: "BUY", size, ... });
 *   const quotes = await blackout.rfq.getQuotes(rfqId);
 *   const tx = await blackout.settlement.prepareFund(settlementId, terms);   // unsigned, with a summary
 *   await blackout.settlement.execute(tx, { confirm: true });               // only now does money move
 *
 * Unsafe actions are explicit: nothing signs a transaction unless `execute` is called with `confirm: true`,
 * and `execute` simulates first unless told otherwise. Coordination requests are EIP-712 signed locally;
 * sizes, limits and quotes are encrypted before they leave the process.
 */
import type { TransgateResult } from "@blackout/proofs";
import type { ActionRequest, Decision, PolicyState } from "@blackout/agent-policy";
import { POLICY_TYPED, requestDigest } from "@blackout/agent-policy";
import type { AgreementStruct, DealView, PreparedTx } from "@blackout/api";

export type ProofPrepare = {
  provider: "zkpass";
  chainId: number;
  ready: boolean;
  appId: string | null;
  schema: { schemaId: string; label: string; predicate: string; use: string };
  requirement: { binding: Hex | null; subject: Address; maxAgeSeconds: number; oneTimeUse: boolean };
  launch: { sdk: string; action: string; args: { appId: string; schemaId: string; recipient: Address } } | null;
  verify: { method: string; path: string; body: Record<string, unknown> };
  condition: { module: Address; params: Hex } | null;
  missing: string[];
};

export type PreparedAgreement = { template?: string; conditions: unknown[]; agreement: AgreementStruct; termsHash: Hex; engine: Address; steps: PreparedTx[] };
export type AgreementStatus = {
  id: Hex;
  closed: boolean;
  registryStatus?: string;
  conditionsMet: boolean;
  conditions: { index: number; module: Address; met: boolean }[];
  canFinalize: boolean;
  canRefund: boolean;
};
import {
  acceptRequest,
  buildCounter,
  buildRevision,
  openCounter,
  buildQuote,
  buildRfq,
  cancelRequest,
  hashTerms,
  keyRequest,
  linkRequest,
  openInvitation,
  openQuote,
  readRequest,
  termsFor,
  type CoordinationKeyPair,
  type EscrowTerms,
  type InboxItem,
  type KeyRecord,
  type NewRfq,
  type QuoteBody,
  type RfqBody,
  type Signer,
} from "@blackout/private-rfq";
import type { AgentPolicy, BlackoutReceipt, Market } from "@blackout/schemas";
import type { Address, Hex, PublicClient, WalletClient } from "viem";

export { verifyWebhook, WEBHOOK_EVENTS } from "@blackout/api";
export type { Delivery, Subscription, WebhookEvent, WebhookEventType } from "@blackout/api";
import type { Delivery, Subscription, WebhookEventType } from "@blackout/api";
export type { DealView, PreparedTx, Signer, EscrowTerms, InboxItem, Market, BlackoutReceipt, Decision };

export class BlackoutApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

/** EIP-712 typed data (viem `signTypedData` shape). */
export type TypedData = { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> };
export type GaslessFunding = { chainId: number; party: Address; fund: TypedData; permit: TypedData | null; next: string; summary: string };

export class UnsafeActionError extends Error {}

export type BlackoutOptions = {
  /** Origin of the BLACKOUT web app, e.g. https://blackout.example — the SDK appends /api/v1. */
  baseUrl: string;
  chainId: number;
  /** Signs coordination requests (viem local account, wallet client account or agent session key). */
  signer?: Signer;
  /** Coordination keypair (from deriveCoordinationKey). Required to read encrypted RFQs and quotes. */
  coordinationKey?: CoordinationKeyPair;
  walletClient?: WalletClient;
  publicClient?: PublicClient;
  fetch?: (req: Request) => Promise<Response>;
  /** Sent as `x-api-key`. Needed for webhooks, and for writes on deployments that require keys. */
  apiKey?: string;
};

type Opened = { item: InboxItem; body: RfqBody };
type OpenedQuote = { quote: InboxItem["quotes"][number]; body: QuoteBody };

/** `authorization` value for signed reads (GET /rfqs). */
export function readAuth(read: unknown): string {
  return `Blackout ${Buffer.from(JSON.stringify(read), "utf8").toString("base64url")}`;
}

/** Unsigned call returned by the API (the server never signs). */
export type UnsignedTx = { chainId: number; from: Address; to: Address; data: Hex; value: "0"; summary: string };

export class Blackout {
  readonly chainId: number;
  private readonly api: string;
  private readonly doFetch: (req: Request) => Promise<Response>;

  constructor(private readonly o: BlackoutOptions) {
    this.chainId = o.chainId;
    this.api = `${o.baseUrl.replace(/\/$/, "")}/api/v1`;
    this.doFetch = o.fetch ?? ((r) => fetch(r));
  }

  // ── transport ──

  async request<T>(method: "GET" | "POST" | "DELETE", path: string, opts: { body?: unknown; headers?: Record<string, string>; idempotencyKey?: string } = {}): Promise<T> {
    const sep = path.includes("?") ? "&" : "?";
    const headers: Record<string, string> = { accept: "application/json", ...opts.headers };
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
    if (this.o.apiKey) headers["x-api-key"] = this.o.apiKey;
    const res = await this.doFetch(
      new Request(`${this.api}${path}${sep}chainId=${this.chainId}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
    );
    const j = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
    if (!res.ok) throw new BlackoutApiError(res.status, j.error?.code ?? "HTTP_ERROR", j.error?.message ?? res.statusText);
    return j as T;
  }

  private signer(): Signer {
    if (!this.o.signer) throw new Error("this call needs `signer`");
    return this.o.signer;
  }
  private key(): CoordinationKeyPair {
    if (!this.o.coordinationKey) throw new Error("this call needs `coordinationKey` (deriveCoordinationKey)");
    return this.o.coordinationKey;
  }

  // ── markets ──

  readonly markets = {
    list: () => this.request<Market[]>("GET", "/markets"),
    /** By symbol or token address. A symbol shared by two tokens is an error: pass the address. */
    get: (symbolOrAddress: string) => this.request<Market>("GET", `/markets/${encodeURIComponent(symbolOrAddress)}`),
  };

  // ── private coordination ──

  readonly keys = {
    register: async () => this.request<KeyRecord>("POST", "/keys", { body: await keyRequest(this.signer(), this.chainId, this.key()) }),
    get: (owner: Address) => this.request<KeyRecord>("GET", `/keys/${owner}`),
  };

  readonly rfq = {
    /** Opens an RFQ. Invitee public keys are looked up unless given. The plaintext body stays with the caller. */
    open: async (n: Omit<NewRfq, "invitees"> & { invitees: (Address | { address: Address; publicKey: Hex })[] }, idempotencyKey?: string) => {
      const invitees = await Promise.all(
        n.invitees.map(async (i) => (typeof i === "string" ? { address: i, publicKey: (await this.keys.get(i)).publicKey as Hex } : i)),
      );
      const { request, body } = await buildRfq(this.signer(), this.chainId, { ...n, invitees });
      const r = await this.request<{ id: Hex; status: string }>("POST", "/rfqs", { body: request, idempotencyKey });
      return { rfqId: r.id, status: r.status, body };
    },
    inbox: async () => this.request<InboxItem[]>("GET", "/rfqs", { headers: { authorization: readAuth(await readRequest(this.signer(), this.chainId)) } }),
    get: async (id: Hex) => this.request<InboxItem>("GET", `/rfqs/${id}`, { headers: { authorization: readAuth(await readRequest(this.signer(), this.chainId)) } }),
    /** Invitee side: decrypt the invitation addressed to the signer. */
    openInvitation: async (id: Hex): Promise<Opened> => {
      const item = await this.rfq.get(id);
      return { item, body: openInvitation(this.key(), this.signer().address, item) };
    },
    /**
     * Invitee side: quote `payAmount` (settlement-asset base units) for the full size. `makerSettlesFrom` puts a
     * different address (e.g. the maker's AgentAccount) on the maker's side of the escrow terms; the maker's
     * client must check it (the MCP server does).
     */
    quote: async (id: Hex, payAmount: bigint, opts: { settleBy: number; validFor?: number; idempotencyKey?: string; makerSettlesFrom?: Address }) => {
      const { item, body } = await this.rfq.openInvitation(id);
      if (!item.makerKey) throw new Error("maker has no coordination key registered");
      const t = termsFor(item.rfq, BigInt(body.size), this.signer().address, payAmount, opts.settleBy);
      const m = opts.makerSettlesFrom;
      const terms = m ? (item.rfq.side === "BUY" ? { ...t, buyer: m } : { ...t, seller: m }) : t;
      const req = await buildQuote(this.signer(), this.chainId, item.rfq, item.makerKey as Hex, terms, Math.floor(Date.now() / 1000) + (opts.validFor ?? 300));
      const r = await this.request<{ quoteId: Hex; status: string }>("POST", `/rfqs/${id}/quotes`, { body: req, idempotencyKey: opts.idempotencyKey });
      return { ...r, terms };
    },
    /** Maker side: every quote decrypted and checked against its public commitment. */
    getQuotes: async (id: Hex): Promise<OpenedQuote[]> => {
      const item = await this.rfq.get(id);
      return item.quotes.map((quote) => ({ quote, body: openQuote(this.key(), quote) }));
    },
    accept: async (id: Hex, q: OpenedQuote, idempotencyKey?: string) => {
      const req = await acceptRequest(this.signer(), this.chainId, id, q.quote.quoteId as Hex, hashTerms(q.body.terms));
      return this.request<{ status: string }>("POST", `/quotes/${q.quote.quoteId}/accept`, { body: req, idempotencyKey });
    },
    /** Maker side: counter one quote with a total price (settlement-asset base units), sealed to the quoter. */
    counter: async (q: OpenedQuote, payAmount: bigint, opts: { validFor?: number; note?: string; idempotencyKey?: string } = {}) => {
      const quoterKey = (await this.keys.get(q.quote.sender as Address)).publicKey as Hex;
      const item = await this.rfq.get(q.quote.rfqId as Hex);
      const exp = Math.min(item.rfq.expiresAt, Math.floor(Date.now() / 1000) + (opts.validFor ?? 300));
      const { request } = await buildCounter(this.signer(), this.chainId, q.quote, quoterKey, payAmount, exp, opts.note);
      return this.request<{ counterId: Hex; status: string }>("POST", `/quotes/${q.quote.quoteId}/counter`, { body: request, idempotencyKey: opts.idempotencyKey });
    },
    /** Quoter side: decrypt counters the maker sent on this RFQ. */
    getCounters: async (id: Hex) => {
      const item = await this.rfq.get(id);
      return item.counters.map((counter) => ({ counter, body: openCounter(this.key(), counter) }));
    },
    /** Quoter side: replace `replaces` with a new quote at `payAmount` (e.g. the countered price). */
    revise: async (id: Hex, replaces: Hex, payAmount: bigint, opts: { settleBy: number; validFor?: number; idempotencyKey?: string; makerSettlesFrom?: Address }) => {
      const { item, body } = await this.rfq.openInvitation(id);
      if (!item.makerKey) throw new Error("maker has no coordination key registered");
      const old = item.quotes.find((q) => q.quoteId.toLowerCase() === replaces.toLowerCase());
      if (!old) throw new Error("no quote of yours with that id on this RFQ");
      const t = termsFor(item.rfq, BigInt(body.size), this.signer().address, payAmount, opts.settleBy);
      const m = opts.makerSettlesFrom;
      const terms = m ? (item.rfq.side === "BUY" ? { ...t, buyer: m } : { ...t, seller: m }) : t;
      const req = await buildRevision(this.signer(), this.chainId, item.rfq, item.makerKey as Hex, replaces, terms, Math.floor(Date.now() / 1000) + (opts.validFor ?? 300));
      const r = await this.request<{ quoteId: Hex; replaces: Hex; status: string }>("POST", `/quotes/${replaces}/revise`, { body: req, idempotencyKey: opts.idempotencyKey });
      return { ...r, terms };
    },
    cancel: async (id: Hex) => this.request<{ status: string }>("POST", `/rfqs/${id}/cancel`, { body: await cancelRequest(this.signer(), this.chainId, id) }),
    linkSettlement: async (id: Hex, settlementId: Hex) =>
      this.request<{ status: string }>("POST", `/rfqs/${id}/settlement`, { body: await linkRequest(this.signer(), this.chainId, id, settlementId) }),
  };

  // ── settlement (non-custodial: the API only ever returns unsigned calls) ──

  readonly settlement = {
    get: (id: Hex) => this.request<DealView>("GET", `/settlements/${id}`),
    prepareFund: (id: Hex, terms: EscrowTerms, from?: Address) =>
      this.request<PreparedTx>("POST", `/settlements/${id}/fund`, { body: { from: from ?? this.walletAddress(), terms } }),
    /** Gasless funding, step 1: EIP-712 Fund (+ EIP-2612 Permit when the token supports it) for `party` to sign. */
    prepareGasless: (id: Hex, terms: EscrowTerms, party?: Address) =>
      this.request<GaslessFunding>("POST", `/settlements/${id}/gasless`, { body: { from: party ?? this.walletAddress(), terms } }),
    /** Gasless funding, step 2: the `fundFor` call any relayer (`from`) may send with the party's signatures. */
    prepareFundFor: (
      id: Hex,
      terms: EscrowTerms,
      sig: { party: Address; signature: Hex; permitSignature?: Hex; permitDeadline?: string | number },
      from?: Address,
    ) => this.request<PreparedTx>("POST", `/settlements/${id}/fund-for`, { body: { ...sig, terms, from: from ?? this.walletAddress() } }),
    prepareRefund: (id: Hex, terms: EscrowTerms, from?: Address) =>
      this.request<PreparedTx>("POST", `/settlements/${id}/refund`, { body: { from: from ?? this.walletAddress(), terms } }),
    /** zkPass proof requirement bound to this settlement id (stateless preflight; the requirement lives in the agreement). */
    proofRequirements: {
      prepare: (id: Hex, args: { schemaId: string; subject: Address; maxAgeSeconds?: number }) =>
        this.request<ProofPrepare>("POST", `/settlements/${id}/proof-requirements`, { body: args }),
      get: (id: Hex, q: { schemaId: string; subject: Address; maxAge?: number }) =>
        this.request<{ met: boolean; condition: { module: Address; params: Hex } | null }>(
          "GET",
          `/settlements/${id}/proof-requirements?schemaId=${encodeURIComponent(q.schemaId)}&subject=${q.subject}&maxAge=${q.maxAge ?? 0}`,
        ),
    },
    /**
     * Sends a prepared call from `walletClient`. Requires `confirm: true`; simulates first (and sends the
     * approval, if any, first). `dryRun: true` simulates and returns without sending anything.
     */
    execute: async (tx: PreparedTx, opts: { confirm?: boolean; dryRun?: boolean; skipSimulation?: boolean } = {}) => {
      const wc = this.o.walletClient;
      const pc = this.o.publicClient;
      if (!wc?.account || !pc) throw new Error("execute needs walletClient (with account) and publicClient");
      if (wc.account.address.toLowerCase() !== tx.from.toLowerCase()) throw new UnsafeActionError(`prepared for ${tx.from}, wallet is ${wc.account.address}`);
      if (tx.chainId !== this.chainId) throw new UnsafeActionError(`prepared for chain ${tx.chainId}`);
      if (!opts.dryRun && opts.confirm !== true) throw new UnsafeActionError(`refusing to move funds without confirm: true — ${tx.summary}`);
      const hashes: Hex[] = [];
      const send = async (to: Address, data: Hex) => {
        const h = await wc.sendTransaction({ account: wc.account!, chain: wc.chain, to, data });
        const r = await pc.waitForTransactionReceipt({ hash: h });
        if (r.status !== "success") throw new Error(`transaction ${h} reverted`);
        hashes.push(h);
      };
      if (tx.approval) {
        const allowance = await pc.readContract({
          address: tx.approval.token,
          abi: [{ type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] }],
          functionName: "allowance",
          args: [tx.from, tx.approval.spender],
        });
        if (allowance < BigInt(tx.approval.amount)) {
          if (opts.dryRun) return { dryRun: true as const, needsApproval: true, summary: tx.summary, hashes };
          await send(tx.approval.tx.to, tx.approval.tx.data);
        }
      }
      if (!opts.skipSimulation) await pc.call({ account: tx.from, to: tx.to, data: tx.data });
      if (opts.dryRun) return { dryRun: true as const, needsApproval: false, summary: tx.summary, hashes };
      await send(tx.to, tx.data);
      return { dryRun: false as const, summary: tx.summary, hashes };
    },
  };

  readonly receipts = {
    get: (settlementId: Hex) => this.request<BlackoutReceipt>("GET", `/receipts/${settlementId}`),
  };

  // ── programmable agreements (AgreementEngine). The API returns unsigned calls; `settlement.execute` sends them. ──

  readonly agreements = {
    templates: () => this.request<{ templates: { id: string; title: string; about: string; params: { name: string; type: string; about: string }[] }[] }>("GET", "/agreements/templates"),
    /** Compile a template (or raw `conditions`) into the engine struct plus approve + create calls for the payer. */
    prepare: (input: { template?: string; params?: Record<string, unknown>; conditions?: unknown[]; payer?: Address; payee: Address; asset: Address; amount: bigint | string; deadline: number }) =>
      this.request<PreparedAgreement>("POST", "/agreements", { body: { ...input, payer: input.payer ?? this.walletAddress(), amount: input.amount.toString() } }),
    status: (id: Hex, agreement: AgreementStruct) => this.request<AgreementStatus>("POST", `/agreements/${id}/status`, { body: { agreement } }),
    prepareAttest: (id: Hex, from?: Address) => this.request<PreparedTx>("POST", `/agreements/${id}/attest`, { body: { from: from ?? this.walletAddress() } }),
    prepareFinalize: (id: Hex, agreement: AgreementStruct, from?: Address) => this.request<PreparedTx>("POST", `/agreements/${id}/finalize`, { body: { agreement, from: from ?? this.walletAddress() } }),
    prepareRefund: (id: Hex, agreement: AgreementStruct, from?: Address) => this.request<PreparedTx>("POST", `/agreements/${id}/refund`, { body: { agreement, from: from ?? this.walletAddress() } }),
  };

  // ── agents ──

  /** Signed webhooks. Verify deliveries with `verifyWebhook` (re-exported here). */
  readonly webhooks = {
    /** Returns the subscription with its signing secret. The secret is only shown here; store it. */
    create: (url: string, events: WebhookEventType[]) => this.request<Subscription>("POST", "/webhooks", { body: { url, events } }),
    list: () => this.request<Omit<Subscription, "secret">[]>("GET", "/webhooks"),
    remove: (id: string) => this.request<{ deleted: string }>("DELETE", `/webhooks/${id}`),
    deliveries: (id: string) => this.request<Delivery[]>("GET", `/webhooks/${id}/deliveries`),
    test: (id: string) => this.request<{ eventId: Hex; deliveries: Delivery[] }>("POST", `/webhooks/${id}/test`, { body: {} }),
  };

  // ── external proofs (zkPass, docs/ZKPASS_INTEGRATION.md) ──

  readonly proofs = {
    /** Proof providers and the honest per-chain status of each zkPass module (LIVE only when it really exists). */
    providers: () => this.request<{ providers: Record<string, unknown>[] }>("GET", "/proofs/providers"),
    schemas: () =>
      this.request<{ provider: "zkpass"; appId: string | null; schemas: { schemaId: string; label: string; predicate: string; use: string }[] }>(
        "GET",
        "/proofs/schemas",
      ),
    zkpass: {
      /**
       * Pre-checks a TransGate `launch(schemaId, recipient)` result (same signature checks as ZkPassVerifier) and, with
       * a `binding`, returns the unsigned registerZkPass tx. The response never contains source data.
       */
      verify: (args: { schemaId: string; recipient: Address; result: TransgateResult; binding?: Hex }) =>
        this.request<{
          receipt: { provider: "zkpass"; proofId: Hex; schemaId: string; status: string; predicate: string; result: boolean; rawValue: null; checkedAt: number };
          subject: Address;
          proofId: Hex;
          reason: string | null;
          registerTx?: { to: Address; data: Hex; summary: string };
        }>("POST", "/proofs/zkpass/verify", { body: args }),
      /** Is the requirement met on chain right now (ZkPassProofCondition semantics)? Also returns the condition params. */
      requirement: (q: { binding: Hex; schemaId: string; subject: Address; maxAge?: number }) =>
        this.request<{ met: boolean; condition: { module: Address; params: Hex } | null }>(
          "GET",
          `/proofs/zkpass/requirement?binding=${q.binding}&schemaId=${encodeURIComponent(q.schemaId)}&subject=${q.subject}&maxAge=${q.maxAge ?? 0}`,
        ),
      /**
       * Preflight a proof: checks the schema, returns the exact TransGate launch arguments when the server has a DevHub
       * app id, the verify call and the agreement condition params. `ready:false` lists what the server is missing.
       */
      prepare: (args: { schemaId: string; subject: Address; binding?: Hex; maxAgeSeconds?: number }) =>
        this.request<ProofPrepare>("POST", "/proofs/zkpass/prepare", { body: args }),
    },
    /** On-chain receipt (ExternalProofRegistry) with freshness state. Ids and hashes only. */
    get: (receiptId: Hex, maxAge?: number) =>
      this.request<{
        receiptId: Hex;
        schemaId: string;
        taskId: string;
        subject: Address;
        consumer: Address | null;
        registeredAt: number;
        consumedAt: number | null;
        state: "Fresh" | "Expiring Soon" | "Expired" | "Consumed";
        rawValue: null;
      }>("GET", `/proofs/${receiptId}${maxAge ? `?maxAge=${maxAge}` : ""}`),
    /** Unsigned consume(receiptId); only the consumer named at registration can send it. */
    prepareConsume: (receiptId: Hex, from: Address) => this.request<UnsignedTx>("POST", `/proofs/${receiptId}/consume`, { body: { from } }),
    /** Every zkPass requirement in an agreement struct (its ZkPassProofCondition entries), each checked on chain. */
    settlementRequirements: (settlementId: Hex, agreement: AgreementStruct) =>
      this.request<{
        settlementId: Hex;
        met: boolean;
        requirements: { index: number; schemaId: string; label: string | null; subject: Address; maxAgeSeconds: number; status: "VERIFIED" | "REQUIRED"; rawValue: null }[];
      }>("POST", `/settlements/${settlementId}/proof-requirements/check`, { body: { agreement } }),
    /** AgentProofGate state: which schema unlocks a session, for which principal, and the binding the next proof uses. */
    gate: (gate: Address) =>
      this.request<{ gate: Address; account: Address | null; principal: Address; schemaId: string; grants: number; nextBinding: Hex; proofRequired: true }>(
        "GET",
        `/proof-gates/${gate}`,
      ),
    /**
     * Unsigned AgentProofGate.grantSessionWithProof for the principal. The proof is pre-checked here and verified again
     * on chain; the session keeps every AgentAccount cap. Send with `settlement.execute(tx, { confirm: true })`-style care.
     */
    prepareSessionWithProof: (
      gate: Address,
      args: {
        from: Address;
        agent: Address;
        result: TransgateResult;
        policyHash: Hex;
        calls: { target: Address; selector: Hex }[];
        limits: { token: Address; perCall: string; daily: string }[];
        validAfter?: number;
        validUntil?: number;
        schemaId?: string;
      },
    ) => this.request<UnsignedTx & { binding: Hex; proofId: Hex }>("POST", `/proof-gates/${gate}/session-with-proof`, { body: args }),
  };

  readonly agents = {
    policy: (agent: Address, account: Address, token?: Address) =>
      this.request<{ policyHash: Hex; active: boolean; validAfter: number; validUntil: number; remaining?: { perCall: string; daily: string } }>(
        "GET",
        `/agents/${agent}/policy?account=${account}${token ? `&token=${token}` : ""}`,
      ),
    /** Proof-gated authority status for this AgentAccount, plus the on-chain requirement when a gate binding is given. */
    proofPolicy: (agent: Address, account: Address, q?: { binding: Hex; schemaId: string; subject: Address; maxAge?: number }) =>
      this.request<{
        provider: "zkpass";
        agent: Address;
        account: Address;
        gate: string;
        requirement: { met: boolean; condition: { module: Address; params: Hex } | null } | null;
      }>(
        "GET",
        `/agents/${agent}/proof-policy?account=${account}${q ? `&binding=${q.binding}&schemaId=${encodeURIComponent(q.schemaId)}&subject=${q.subject}&maxAge=${q.maxAge ?? 0}` : ""}`,
      ),
    /** Dry-run the policy pipeline server-side. `sign` is the agent key; nothing is executed. */
    simulate: async (args: {
      policy: AgentPolicy;
      policySignature: Hex;
      request: ActionRequest;
      sign: (digest: Hex) => Promise<Hex>;
      state?: PolicyState;
      account?: Address;
    }) =>
      this.request<{ dryRun: true; decision: Decision; onchain?: { matches: boolean; active: boolean; policyHash: Hex } }>("POST", `/agents/${args.request.agent}/simulate`, {
        body: {
          policy: args.policy,
          policySignature: args.policySignature,
          request: args.request,
          signature: await args.sign(requestDigest(args.request)),
          state: args.state,
          account: args.account,
        },
      }),
  };

  private walletAddress(): Address {
    const a = this.o.walletClient?.account?.address ?? this.o.signer?.address;
    if (!a) throw new Error("pass `from`, or configure walletClient/signer");
    return a;
  }
}

/** Typed data the policy owner signs (pass to `signTypedData`). */
export function policyTypedData(p: AgentPolicy) {
  return { ...POLICY_TYPED, message: { ...p, validAfter: BigInt(p.validAfter), validUntil: BigInt(p.validUntil) } } as const;
}
