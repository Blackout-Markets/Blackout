/** Static reference content for /developers. Every route, method and tool here exists in the repo (docs/API_SPEC.md). */

export type Auth = "none" | "eip712" | "signed-read" | "api-key" | "body" | "unsigned";

export type Route = { method: "GET" | "POST" | "DELETE"; path: string; auth: Auth; what: string; notes?: string };

export const AUTH_LABEL: Record<Auth, string> = {
  none: "open",
  eip712: "EIP-712 body",
  "signed-read": "signed read",
  "api-key": "x-api-key",
  body: "{ from, terms }",
  unsigned: "returns unsigned tx",
};

export const ROUTE_GROUPS: { title: string; blurb: string; routes: Route[] }[] = [
  {
    title: "Markets",
    blurb: "Stock Token registry. Read-only, no signature.",
    routes: [
      { method: "GET", path: "/markets", auth: "none", what: "All markets on the chain." },
      {
        method: "GET",
        path: "/markets/:symbolOrAddress",
        auth: "none",
        what: "One market. Prefer the token address.",
        notes: "A symbol shared by two tokens returns 409 AMBIGUOUS_SYMBOL.",
      },
    ],
  },
  {
    title: "Coordination keys",
    blurb: "Each party publishes an X25519 public key once, so others can encrypt RFQs and quotes to it.",
    routes: [
      { method: "POST", path: "/keys", auth: "eip712", what: "Register your coordination public key (KeyRequest)." },
      { method: "GET", path: "/keys/:owner", auth: "none", what: "Look up someone's public key." },
    ],
  },
  {
    title: "Private RFQ",
    blurb: "Size, limit price and quotes travel only as ciphertext. The relay sees who talks to whom, not what.",
    routes: [
      { method: "POST", path: "/rfqs", auth: "eip712", what: "Open an RFQ encrypted to the invited makers." },
      { method: "GET", path: "/rfqs", auth: "signed-read", what: "Your inbox: RFQs you opened or were invited to." },
      { method: "GET", path: "/rfqs/:id", auth: "signed-read", what: "One RFQ. Not a party -> 404." },
      { method: "POST", path: "/rfqs/:id/quotes", auth: "eip712", what: "Submit an encrypted quote.", notes: "quote.rfqId must match the path." },
      { method: "POST", path: "/quotes/:id/accept", auth: "eip712", what: "Accept a quote (RFQ maker only).", notes: "A replaced quote returns 409." },
      { method: "POST", path: "/quotes/:id/counter", auth: "eip712", what: "Counter a quote with a price sealed to the quoter (maker only).", notes: "RFQ moves to NEGOTIATING." },
      { method: "POST", path: "/quotes/:id/revise", auth: "eip712", what: "Replace your quote :id with a new one, e.g. at the countered price (quoter only)." },
      { method: "POST", path: "/rfqs/:id/cancel", auth: "eip712", what: "Cancel your RFQ." },
      { method: "POST", path: "/rfqs/:id/settlement", auth: "eip712", what: "Link the escrow settlement id to the RFQ." },
    ],
  },
  {
    title: "Settlement",
    blurb: "Writes return an UNSIGNED transaction (PreparedTx) plus any ERC-20 approval. You sign and send.",
    routes: [
      { method: "GET", path: "/settlements/:id", auth: "none", what: "Deal state from BilateralEscrow: OPEN, PARTIALLY_FUNDED or CLOSED." },
      {
        method: "POST",
        path: "/settlements/:id/fund",
        auth: "body",
        what: "Prepare the funding tx for your side.",
        notes: "terms must hash to the deal id, otherwise 409 TERMS_MISMATCH.",
      },
      { method: "POST", path: "/settlements/:id/refund", auth: "body", what: "Prepare a refund.", notes: "Only after the deadline (NOT_EXPIRED before)." },
      {
        method: "POST",
        path: "/settlements/:id/proof-requirements",
        auth: "unsigned",
        what: "Preflight the zkPass proof bound to this settlement id (schema, subject, max age).",
        notes: "Requires zkPass to be configured; readiness and missing owner actions are returned honestly.",
      },
      { method: "GET", path: "/settlements/:id/proof-requirements?schemaId=&subject=&maxAge=", auth: "none", what: "Is the proof requirement met on chain right now, plus the agreement condition params." },
    ],
  },
  {
    title: "Agreements",
    blurb: "Programmable escrow on AgreementEngine. Templates compile to the exact on-chain struct; you sign and send the calls.",
    routes: [
      { method: "GET", path: "/agreements/templates", auth: "none", what: "Templates (arbiter_escrow, delivery_vs_payment, milestone, panel, payer_or_arbiter, after_deal, time_lock, optimistic) with `available` for this chain." },
      {
        method: "POST",
        path: "/agreements",
        auth: "unsigned",
        what: "Compile { template, params, payer, payee, asset, amount, deadline } (or raw conditions) into the struct + approve and create calls.",
        notes: "Checks the asset and every condition module against the factory allowlist.",
      },
      { method: "POST", path: "/agreements/:id/status", auth: "unsigned", what: "Per-condition result, registry status, canFinalize / canRefund. Body: { agreement }." },
      { method: "POST", path: "/agreements/:id/attest", auth: "unsigned", what: "Unsigned attest call for { from }. Counts only where a condition names that wallet." },
      { method: "POST", path: "/agreements/:id/object", auth: "unsigned", what: "Unsigned objection for { from } (optimistic agreements)." },
      { method: "POST", path: "/agreements/:id/finalize", auth: "unsigned", what: "Unsigned release to the payee.", notes: "409 CONDITIONS_UNMET or PAST_DEADLINE when it would revert." },
      { method: "POST", path: "/agreements/:id/refund", auth: "unsigned", what: "Unsigned refund to the payer.", notes: "Only after the deadline (NOT_EXPIRED before)." },
    ],
  },
  {
    title: "Receipts",
    blurb: "Public proof that a deal settled. Contains ids, hashes and proof types, never size or price.",
    routes: [
      { method: "GET", path: "/receipts/:id", auth: "none", what: "Receipt for a settled id.", notes: "Not settled -> 404 immediately. Add &block=<n> to skip the log scan." },
    ],
  },
  {
    title: "Agents",
    blurb: "Delegated trading through an AgentAccount with an owner-signed policy.",
    routes: [
      { method: "GET", path: "/agents/:agent/policy?account=&token=", auth: "none", what: "On-chain session state and remaining per-call / daily limits." },
      { method: "POST", path: "/agents/:agent/simulate", auth: "eip712", what: "Dry-run the full policy pipeline. Nothing executes." },
      {
        method: "GET",
        path: "/agents/:agent/proof-policy?account=&binding=&schemaId=&subject=&maxAge=",
        auth: "none",
        what: "zkPass proof-gated authority status, plus the on-chain requirement when a gate binding is given.",
      },
    ],
  },
  {
    title: "Proofs (zkPass)",
    blurb: "External zkTLS proofs. The server verifies a TransGate result, never source data; status is honest per chain.",
    routes: [
      { method: "GET", path: "/proofs/providers", auth: "none", what: "zkPass module status per chain (LIVE only when the contract exists)." },
      { method: "GET", path: "/proofs/schemas", auth: "none", what: "Configured schemas and the DevHub app id (null until registered)." },
      {
        method: "POST",
        path: "/proofs/zkpass/prepare",
        auth: "none",
        what: "Body {schemaId, subject, binding?, maxAgeSeconds?}. Returns the exact TransGate launch args when ready, the verify call and condition params.",
      },
      { method: "POST", path: "/proofs/zkpass/verify", auth: "none", what: "Body {schemaId, recipient, result, binding?}. Same checks as ZkPassVerifier; returns the log-safe receipt and an optional register tx." },
      { method: "GET", path: "/proofs/zkpass/requirement?binding=&schemaId=&subject=&maxAge=", auth: "none", what: "Is the requirement met on chain now, plus the agreement condition params." },
    ],
  },
  {
    title: "Webhooks",
    blurb: "Need an API key (the key owns the subscription).",
    routes: [
      { method: "POST", path: "/webhooks", auth: "api-key", what: "Subscribe { url, events[] }. The secret is returned only in this response." },
      { method: "GET", path: "/webhooks", auth: "api-key", what: "Your subscriptions, without secrets." },
      { method: "DELETE", path: "/webhooks/:id", auth: "api-key", what: "Remove a subscription." },
      { method: "GET", path: "/webhooks/:id/deliveries", auth: "api-key", what: "Last 100 deliveries: status, attempts, lastError." },
      { method: "POST", path: "/webhooks/:id/test", auth: "api-key", what: "Send a webhook.test event now." },
    ],
  },
];

export const ERRORS: [number, string, string][] = [
  [400, "BAD_REQUEST", "Body or parameter failed validation."],
  [400, "UNSUPPORTED_CHAIN", "chainId is not served. Use 46630."],
  [401, "UNAUTHENTICATED", "Signed read missing or invalid."],
  [401, "API_KEY_REQUIRED", "This deployment requires x-api-key on writes."],
  [401, "BAD_API_KEY", "Unknown API key."],
  [404, "NOT_FOUND", "No such object, or you are not a party to it."],
  [409, "TERMS_MISMATCH", "The terms you sent do not hash to this settlement id."],
  [409, "ALREADY_FUNDED", "Your side of the escrow is already funded."],
  [409, "AMBIGUOUS_SYMBOL", "Two tokens share the symbol. Use the address."],
  [409, "PAST_DEADLINE", "Too late to fund."],
  [409, "NOT_EXPIRED", "Too early to refund."],
  [413, "TOO_LARGE", "Body over 256 KiB."],
  [422, "IDEMPOTENCY_CONFLICT", "Same Idempotency-Key, different body."],
  [422, "RELAY_REJECTED", "The coordination relay refused the signed request (see message)."],
  [429, "RATE_LIMITED", "Over 120 req/min per key, or 30 per IP without one."],
];

export type SdkMethod = { call: string; does: string; needs?: string };

export const SDK_GROUPS: { ns: string; methods: SdkMethod[] }[] = [
  {
    ns: "markets",
    methods: [
      { call: "list()", does: "All markets on the chain." },
      { call: "get(symbolOrAddress)", does: "One market." },
    ],
  },
  {
    ns: "keys",
    methods: [
      { call: "register()", does: "Publish your coordination public key.", needs: "signer, coordinationKey" },
      { call: "get(owner)", does: "Someone's public key." },
    ],
  },
  {
    ns: "rfq",
    methods: [
      { call: "open({ ...terms, invitees }, idemKey?)", does: "Encrypt the RFQ to each invitee and post it.", needs: "signer, coordinationKey" },
      { call: "inbox()", does: "RFQs you opened or were invited to (signed read).", needs: "signer" },
      { call: "get(id)", does: "One RFQ (signed read).", needs: "signer" },
      { call: "openInvitation(id)", does: "Decrypt an RFQ you were invited to.", needs: "coordinationKey" },
      { call: "quote(id, payAmount, { settleBy, validFor? })", does: "Encrypt and submit a quote.", needs: "signer, coordinationKey" },
      { call: "getQuotes(id)", does: "Decrypt the quotes on your RFQ.", needs: "coordinationKey" },
      { call: "counter(quote, payAmount, { note?, validFor? })", does: "Maker: counter one quote; the price is sealed to the quoter.", needs: "signer, coordinationKey" },
      { call: "getCounters(id)", does: "Quoter: decrypt counters on your quotes.", needs: "coordinationKey" },
      { call: "revise(id, replaces, payAmount, { settleBy })", does: "Quoter: replace a quote (e.g. at the counter price).", needs: "signer, coordinationKey" },
      { call: "accept(id, quote)", does: "Accept one quote.", needs: "signer" },
      { call: "cancel(id)", does: "Cancel your RFQ.", needs: "signer" },
      { call: "linkSettlement(id, settlementId)", does: "Attach the escrow id.", needs: "signer" },
    ],
  },
  {
    ns: "settlement",
    methods: [
      { call: "get(id)", does: "Deal state." },
      { call: "prepareFund(id, terms, from?)", does: "Unsigned funding tx + approval." },
      { call: "prepareRefund(id, terms, from?)", does: "Unsigned refund tx." },
      { call: "proofRequirements.prepare(id, { schemaId, subject })", does: "zkPass proof preflight bound to the settlement id." },
      { call: "proofRequirements.get(id, { schemaId, subject })", does: "On-chain requirement status + condition params." },
      {
        call: "execute(tx, { confirm: true, dryRun? })",
        does: "Checks wallet and chain, simulates, sends the approval only if allowance is short, then sends. Refuses without confirm: true.",
        needs: "walletClient, publicClient",
      },
    ],
  },
  { ns: "receipts", methods: [{ call: "get(settlementId)", does: "Public receipt." }] },
  {
    ns: "agreements",
    methods: [
      { call: "templates()", does: "List agreement templates." },
      { call: "prepare({ template, params, payee, asset, amount, deadline })", does: "Struct + approve and create calls (send with settlement.execute)." },
      { call: "status(id, agreement)", does: "Live condition results." },
      { call: "prepareAttest(id) / prepareFinalize(id, a) / prepareRefund(id, a)", does: "Unsigned attest, release and refund calls." },
    ],
  },
  {
    ns: "webhooks",
    methods: [
      { call: "create(url, events)", does: "Subscribe. Store the returned secret.", needs: "apiKey" },
      { call: "list() / remove(id)", does: "Manage subscriptions.", needs: "apiKey" },
      { call: "deliveries(id) / test(id)", does: "Debug deliveries.", needs: "apiKey" },
    ],
  },
  {
    ns: "agents",
    methods: [
      { call: "policy(agent, account, token?)", does: "Session state and remaining limits." },
      { call: "simulate({ policy, request })", does: "Dry-run a request against the signed policy." },
      { call: "proofPolicy(agent, account, { binding, schemaId, subject })", does: "Proof-gated authority status + on-chain requirement." },
    ],
  },
  {
    ns: "proofs",
    methods: [
      { call: "providers() / schemas()", does: "zkPass module status and configured schemas." },
      { call: "zkpass.prepare({ schemaId, subject, binding? })", does: "TransGate launch args (when ready), verify call, condition params." },
      { call: "zkpass.verify({ schemaId, recipient, result, binding? })", does: "Pre-check a TransGate result; optional register tx." },
      { call: "zkpass.requirement({ binding, schemaId, subject, maxAge? })", does: "On-chain requirement status." },
    ],
  },
];

export const MCP_TOOLS: { name: string; kind: "read" | "write"; does: string }[] = [
  { name: "blackout_get_markets", kind: "read", does: "List markets." },
  { name: "blackout_get_market", kind: "read", does: "One market by address or symbol." },
  { name: "blackout_list_rfqs", kind: "read", does: "The agent's RFQ inbox." },
  { name: "blackout_get_rfq_status", kind: "read", does: "Status of one RFQ." },
  { name: "blackout_get_quotes", kind: "read", does: "Decrypted quotes on the agent's RFQ." },
  { name: "blackout_get_receipt", kind: "read", does: "Public receipt." },
  { name: "blackout_get_agent_policy", kind: "read", does: "Policy and remaining limits." },
  { name: "blackout_simulate_action", kind: "read", does: "Run the policy pipeline without acting." },
  { name: "blackout_list_proof_schemas", kind: "read", does: "zkPass schemas and honest per-chain module status." },
  { name: "blackout_prepare_zkpass_proof", kind: "read", does: "Preflight a proof; returns TransGate launch args and condition params." },
  { name: "blackout_verify_external_proof", kind: "read", does: "Check a TransGate result; raw value is never returned." },
  { name: "blackout_get_proof_requirement", kind: "read", does: "On-chain proof requirement status." },
  { name: "blackout_get_agent_proof_policy", kind: "read", does: "Proof-gated authority status for an AgentAccount." },
  { name: "blackout_create_rfq", kind: "write", does: "Open an encrypted RFQ." },
  { name: "blackout_submit_quote", kind: "write", does: "Quote on an RFQ (dry-run only in v1)." },
  { name: "blackout_get_counters", kind: "read", does: "Decrypted counter prices on the agent's quotes." },
  { name: "blackout_counter_quote", kind: "write", does: "Counter a quote on the agent's RFQ (price sealed to the quoter)." },
  { name: "blackout_revise_quote", kind: "write", does: "Replace one of the agent's quotes (dry-run only in v1)." },
  { name: "blackout_accept_quote", kind: "write", does: "Accept a quote." },
  { name: "blackout_fund_settlement", kind: "write", does: "Approve + fund the agent's side via the session key." },
  { name: "blackout_refund", kind: "write", does: "Refund after the deadline." },
  { name: "blackout_agreement_templates", kind: "read", does: "List agreement templates." },
  { name: "blackout_get_agreement", kind: "read", does: "Condition results of an agreement the agent created." },
  { name: "blackout_create_agreement", kind: "write", does: "Lock funds from the AgentAccount in a template agreement." },
  { name: "blackout_refund_agreement", kind: "write", does: "Return an expired agreement's funds to the AgentAccount." },
];

export const STEPS: { n: string; title: string; body: string }[] = [
  { n: "1", title: "Publish a key", body: "Each party signs once to derive an X25519 coordination key and registers the public half (POST /keys)." },
  { n: "2", title: "Open an RFQ", body: "The taker encrypts size and limit to each invited maker (POST /rfqs). The relay stores ciphertext only." },
  { n: "3", title: "Quote, negotiate, accept", body: "Makers reply with encrypted quotes. The taker can counter one privately (POST /quotes/:id/counter), the maker revises (POST /quotes/:id/revise), and the taker accepts the live quote (POST /quotes/:id/accept)." },
  { n: "4", title: "Fund the escrow", body: "Both sides get an unsigned tx from POST /settlements/:id/fund and send it from their own wallet." },
  { n: "5", title: "Settle atomically", body: "When both deposits are in, BilateralEscrow swaps them in one tx. Before the deadline neither side can be short-changed; after it, either can refund." },
  { n: "6", title: "Prove it", body: "A public receipt (GET /receipts/:id) shows that it settled, without revealing size or price." },
];
