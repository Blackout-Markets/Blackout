import { canTransition, type EncryptedQuote, type RFQ, type RfqStatus } from "@blackout/schemas";
import { recoverTypedDataAddress, type Address, type Hex } from "viem";
import {
  ACCEPT_TYPES,
  AcceptRequest,
  CANCEL_TYPES,
  CancelRequest,
  coordinationDomain,
  COUNTER_TYPES,
  counterMessage,
  CounterRequest,
  REVISE_TYPES,
  ReviseRequest,
  type EncryptedCounter,
  KEY_TYPES,
  KeyRequest,
  LINK_TYPES,
  LinkRequest,
  OpenRfqRequest,
  openRfqMessage,
  QUOTE_TYPES,
  quoteMessage,
  QuoteRequest,
  READ_TYPES,
  ReadRequest,
  RFQ_TYPES,
  type Invitation,
} from "./protocol";

/**
 * Coordination relay (brief §21). It routes ciphertext and enforces the public rules: signatures, invitation
 * lists, expiry and the RFQ state machine. It holds no keys and never sees size, limit or quote terms.
 * Storage is pluggable; the default is in-memory (a dev relay, wiped on restart).
 */

export class RelayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Acceptance = { quoteId: Hex; termsHash: Hex; signature: Hex; at: number };

export type RfqRecord = {
  chainId: number;
  rfq: RFQ;
  invitations: Invitation[];
  signature: Hex;
  quotes: EncryptedQuote[];
  /** Maker counters, one envelope per quote they answer. */
  counters?: EncryptedCounter[];
  /** quoteIds withdrawn by a revision; they can no longer be accepted. */
  replaced?: Hex[];
  acceptance?: Acceptance;
  settlementId?: Hex;
  updatedAt: number;
};

export type KeyRecord = { owner: Address; publicKey: Hex; issuedAt: number; signature: Hex };

export interface RelayStore {
  getRfq(id: string): RfqRecord | undefined;
  putRfq(r: RfqRecord): void;
  rfqsFor(address: string): RfqRecord[];
  getKey(owner: string): KeyRecord | undefined;
  putKey(k: KeyRecord): void;
  stats(): { rfqs: number; quotes: number; keys: number };
}

export class MemoryStore implements RelayStore {
  private rfqs = new Map<string, RfqRecord>();
  private keys = new Map<string, KeyRecord>();
  getRfq(id: string) {
    return this.rfqs.get(id.toLowerCase());
  }
  putRfq(r: RfqRecord) {
    this.rfqs.set(r.rfq.id.toLowerCase(), r);
  }
  rfqsFor(address: string) {
    const a = address.toLowerCase();
    return [...this.rfqs.values()].filter(
      (r) => r.rfq.maker.toLowerCase() === a || r.invitations.some((i) => i.recipient.toLowerCase() === a),
    );
  }
  getKey(owner: string) {
    return this.keys.get(owner.toLowerCase());
  }
  putKey(k: KeyRecord) {
    this.keys.set(k.owner.toLowerCase(), k);
  }
  stats() {
    let quotes = 0;
    for (const r of this.rfqs.values()) quotes += r.quotes.length;
    return { rfqs: this.rfqs.size, quotes, keys: this.keys.size };
  }
}

export type RelayOptions = {
  chainIds: readonly number[];
  store?: RelayStore;
  now?: () => number;
  /** Optional on-chain check that `settlementId` exists and commits to `termsHash`. */
  verifySettlement?: (chainId: number, settlementId: Hex, termsHash: Hex) => Promise<boolean>;
};

export const LIMITS = {
  maxRfqLifetime: 24 * 3600,
  clockSkew: 120,
  readWindow: 300,
  quotesPerSender: 3,
  /** Revisions per sender per RFQ, and counters per quote. */
  revisionsPerSender: 10,
  countersPerQuote: 5,
} as const;

const OPEN_FOR_QUOTES: RfqStatus[] = ["OPEN", "QUOTING", "NEGOTIATING"];
const isReplaced = (r: RfqRecord, quoteId: string) => (r.replaced ?? []).some((x) => x.toLowerCase() === quoteId.toLowerCase());

export class CoordinationRelay {
  readonly store: RelayStore;
  private readonly now: () => number;
  constructor(private readonly opts: RelayOptions) {
    this.store = opts.store ?? new MemoryStore();
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  }

  private chain(chainId: number) {
    if (!this.opts.chainIds.includes(chainId)) throw new RelayError(400, `chain ${chainId} not served by this relay`);
    return coordinationDomain(chainId);
  }

  private load(id: string): RfqRecord {
    const r = this.store.getRfq(id);
    if (!r) throw new RelayError(404, "rfq not found");
    return this.expire(r);
  }

  /** Lazily applies expiry so reads and writes always see the current status. */
  private expire(r: RfqRecord): RfqRecord {
    if (this.now() > r.rfq.expiresAt && canTransition(r.rfq.status, "EXPIRED") && r.rfq.status !== "READY_TO_FUND") {
      r.rfq = { ...r.rfq, status: "EXPIRED" };
      r.updatedAt = this.now();
      this.store.putRfq(r);
    }
    return r;
  }

  private move(r: RfqRecord, to: RfqStatus) {
    if (!canTransition(r.rfq.status, to)) throw new RelayError(409, `rfq is ${r.rfq.status}, cannot move to ${to}`);
    r.rfq = { ...r.rfq, status: to };
    r.updatedAt = this.now();
  }

  async registerKey(input: unknown): Promise<KeyRecord> {
    const k = parse(KeyRequest, input);
    const domain = this.chain(k.chainId);
    this.fresh(k.issuedAt, LIMITS.clockSkew);
    const signer = await recover(domain, KEY_TYPES, "CoordinationKey", {
      owner: k.owner as Address,
      publicKey: k.publicKey as Hex,
      issuedAt: BigInt(k.issuedAt),
    }, k.signature as Hex);
    if (!same(signer, k.owner)) throw new RelayError(401, "signature is not from owner");
    const prev = this.store.getKey(k.owner);
    if (prev && prev.issuedAt > k.issuedAt) throw new RelayError(409, "a newer key is already registered");
    const rec: KeyRecord = { owner: k.owner as Address, publicKey: k.publicKey as Hex, issuedAt: k.issuedAt, signature: k.signature as Hex };
    this.store.putKey(rec);
    return rec;
  }

  getKey(owner: string): KeyRecord | undefined {
    return this.store.getKey(owner);
  }

  async openRfq(input: unknown): Promise<{ id: string; status: RfqStatus }> {
    const req = parse(OpenRfqRequest, input);
    const domain = this.chain(req.chainId);
    const { rfq, invitations } = req;
    const now = this.now();
    if (rfq.status !== "OPEN") throw new RelayError(400, "new rfq must be OPEN");
    if (rfq.privacyMode !== "PRIVATE_COORDINATION") throw new RelayError(400, "this relay only serves Private Coordination");
    if (Math.abs(rfq.createdAt - now) > LIMITS.clockSkew) throw new RelayError(400, "createdAt is not current");
    if (rfq.expiresAt <= now || rfq.expiresAt - rfq.createdAt > LIMITS.maxRfqLifetime)
      throw new RelayError(400, "expiry must be in the future and within 24h");
    const recipients = new Set(invitations.map((i) => i.recipient.toLowerCase()));
    if (recipients.size !== invitations.length) throw new RelayError(400, "duplicate invitee");
    if (recipients.has(rfq.maker.toLowerCase())) throw new RelayError(400, "maker cannot invite itself");
    if (this.store.getRfq(rfq.id)) throw new RelayError(409, "rfq id already used");
    const signer = await recover(domain, RFQ_TYPES, "OpenRfq", openRfqMessage(rfq, invitations as Invitation[]), req.signature as Hex);
    if (!same(signer, rfq.maker)) throw new RelayError(401, "signature is not from maker");
    this.store.putRfq({
      chainId: req.chainId,
      rfq,
      invitations: invitations as Invitation[],
      signature: req.signature as Hex,
      quotes: [],
      updatedAt: now,
    });
    return { id: rfq.id, status: rfq.status };
  }

  async submitQuote(input: unknown): Promise<{ quoteId: string; status: RfqStatus }> {
    const { chainId, quote } = parse(QuoteRequest, input);
    const domain = this.chain(chainId);
    const r = this.load(quote.rfqId);
    if (r.chainId !== chainId) throw new RelayError(400, "chain mismatch");
    if (!OPEN_FOR_QUOTES.includes(r.rfq.status)) throw new RelayError(409, `rfq is ${r.rfq.status}`);
    if (!r.invitations.some((i) => same(i.recipient, quote.sender))) throw new RelayError(403, "sender was not invited");
    if (!same(quote.recipient, r.rfq.maker)) throw new RelayError(400, "quote must be addressed to the maker");
    if (quote.expiresAt <= this.now() || quote.expiresAt > r.rfq.expiresAt)
      throw new RelayError(400, "quote expiry must be in the future and not after the rfq");
    if (r.quotes.some((q) => q.quoteId.toLowerCase() === quote.quoteId.toLowerCase()))
      throw new RelayError(409, "quote id already used");
    if (r.quotes.filter((q) => same(q.sender, quote.sender) && !isReplaced(r, q.quoteId)).length >= LIMITS.quotesPerSender)
      throw new RelayError(429, "quote limit reached for this rfq");
    const signer = await recover(domain, QUOTE_TYPES, "Quote", quoteMessage(quote), quote.signature as Hex);
    if (!same(signer, quote.sender)) throw new RelayError(401, "signature is not from sender");
    r.quotes.push(quote);
    if (r.rfq.status === "OPEN") this.move(r, "QUOTING");
    r.updatedAt = this.now();
    this.store.putRfq(r);
    return { quoteId: quote.quoteId, status: r.rfq.status };
  }

  async accept(input: unknown): Promise<{ status: RfqStatus }> {
    const a = parse(AcceptRequest, input);
    const domain = this.chain(a.chainId);
    const r = this.load(a.rfqId);
    const q = r.quotes.find((x) => x.quoteId.toLowerCase() === a.quoteId.toLowerCase());
    if (!q) throw new RelayError(404, "quote not found");
    if (isReplaced(r, q.quoteId)) throw new RelayError(409, "quote was replaced by a revision");
    if (q.expiresAt <= this.now()) throw new RelayError(409, "quote expired");
    if (q.quoteCommitment.toLowerCase() !== a.termsHash.toLowerCase()) throw new RelayError(400, "termsHash is not the quote commitment");
    const signer = await recover(domain, ACCEPT_TYPES, "Accept", {
      rfqId: a.rfqId as Hex,
      quoteId: a.quoteId as Hex,
      termsHash: a.termsHash as Hex,
    }, a.signature as Hex);
    if (!same(signer, r.rfq.maker)) throw new RelayError(401, "only the maker can accept");
    this.move(r, "ACCEPTED");
    r.acceptance = { quoteId: a.quoteId as Hex, termsHash: a.termsHash as Hex, signature: a.signature as Hex, at: this.now() };
    this.store.putRfq(r);
    return { status: r.rfq.status };
  }

  /** Maker answers one quote with an encrypted counter price. Moves the RFQ to NEGOTIATING. */
  async counter(input: unknown): Promise<{ counterId: string; status: RfqStatus }> {
    const { chainId, counter: c } = parse(CounterRequest, input) as { chainId: number; counter: EncryptedCounter };
    const domain = this.chain(chainId);
    const r = this.load(c.rfqId);
    if (r.chainId !== chainId) throw new RelayError(400, "chain mismatch");
    if (!OPEN_FOR_QUOTES.includes(r.rfq.status)) throw new RelayError(409, `rfq is ${r.rfq.status}`);
    if (!same(c.sender, r.rfq.maker)) throw new RelayError(403, "only the maker can counter");
    const q = r.quotes.find((x) => x.quoteId.toLowerCase() === c.quoteId.toLowerCase());
    if (!q) throw new RelayError(404, "quote not found");
    if (isReplaced(r, q.quoteId)) throw new RelayError(409, "quote was replaced by a revision");
    if (!same(c.recipient, q.sender)) throw new RelayError(400, "counter must be addressed to the quoter");
    if (c.expiresAt <= this.now() || c.expiresAt > r.rfq.expiresAt) throw new RelayError(400, "counter expiry must be in the future and not after the rfq");
    const counters = r.counters ?? [];
    if (counters.some((x) => x.counterId.toLowerCase() === c.counterId.toLowerCase())) throw new RelayError(409, "counter id already used");
    if (counters.filter((x) => x.quoteId.toLowerCase() === c.quoteId.toLowerCase()).length >= LIMITS.countersPerQuote)
      throw new RelayError(429, "counter limit reached for this quote");
    const signer = await recover(domain, COUNTER_TYPES, "Counter", counterMessage(c), c.signature);
    if (!same(signer, r.rfq.maker)) throw new RelayError(401, "signature is not from the maker");
    r.counters = [...counters, c];
    if (r.rfq.status !== "NEGOTIATING") this.move(r, "NEGOTIATING");
    r.updatedAt = this.now();
    this.store.putRfq(r);
    return { counterId: c.counterId, status: r.rfq.status };
  }

  /** Quoter replaces one of its quotes with a new one (e.g. meeting a counter). The old quote can no longer be accepted. */
  async revise(input: unknown): Promise<{ quoteId: string; replaces: string; status: RfqStatus }> {
    const v = parse(ReviseRequest, input);
    const domain = this.chain(v.chainId);
    const r = this.load(v.quote.rfqId);
    const old = r.quotes.find((x) => x.quoteId.toLowerCase() === v.replaces.toLowerCase());
    if (!old) throw new RelayError(404, "quote to replace not found");
    if (!same(old.sender, v.quote.sender)) throw new RelayError(403, "only the quoter can revise its quote");
    if (isReplaced(r, old.quoteId)) throw new RelayError(409, "quote was already replaced");
    if (r.acceptance) throw new RelayError(409, "rfq already has an accepted quote");
    if (r.quotes.filter((q) => same(q.sender, old.sender)).length >= LIMITS.quotesPerSender + LIMITS.revisionsPerSender)
      throw new RelayError(429, "revision limit reached for this rfq");
    const signer = await recover(domain, REVISE_TYPES, "Revise", { rfqId: v.quote.rfqId as Hex, replaces: v.replaces as Hex, quoteId: v.quote.quoteId as Hex }, v.signature as Hex);
    if (!same(signer, old.sender)) throw new RelayError(401, "revision is not signed by the quoter");
    // validate and store the new quote with the ordinary rules, then retire the old one
    r.replaced = [...(r.replaced ?? []), old.quoteId as Hex];
    this.store.putRfq(r);
    try {
      const res = await this.submitQuote({ chainId: v.chainId, quote: v.quote });
      return { quoteId: res.quoteId, replaces: old.quoteId, status: res.status };
    } catch (e) {
      r.replaced = (r.replaced ?? []).filter((x) => x.toLowerCase() !== old.quoteId.toLowerCase());
      this.store.putRfq(r);
      throw e;
    }
  }

  async cancel(input: unknown): Promise<{ status: RfqStatus }> {
    const c = parse(CancelRequest, input);
    const domain = this.chain(c.chainId);
    const r = this.load(c.rfqId);
    const signer = await recover(domain, CANCEL_TYPES, "Cancel", { rfqId: c.rfqId as Hex }, c.signature as Hex);
    if (!same(signer, r.rfq.maker)) throw new RelayError(401, "only the maker can cancel");
    this.move(r, "CANCELLED");
    this.store.putRfq(r);
    return { status: r.rfq.status };
  }

  async linkSettlement(input: unknown): Promise<{ status: RfqStatus }> {
    const l = parse(LinkRequest, input);
    const domain = this.chain(l.chainId);
    const r = this.load(l.rfqId);
    if (!r.acceptance) throw new RelayError(409, "rfq has no accepted quote");
    const winner = r.quotes.find((q) => q.quoteId.toLowerCase() === r.acceptance!.quoteId.toLowerCase())!;
    if (!same(l.by, r.rfq.maker) && !same(l.by, winner.sender)) throw new RelayError(403, "only a party can link settlement");
    const signer = await recover(domain, LINK_TYPES, "LinkSettlement", {
      rfqId: l.rfqId as Hex,
      settlementId: l.settlementId as Hex,
    }, l.signature as Hex);
    if (!same(signer, l.by)) throw new RelayError(401, "signature is not from by");
    if (this.opts.verifySettlement && !(await this.opts.verifySettlement(r.chainId, l.settlementId as Hex, r.acceptance.termsHash)))
      throw new RelayError(400, "settlement not found on chain for the accepted terms");
    this.move(r, "READY_TO_FUND");
    r.settlementId = l.settlementId as Hex;
    this.store.putRfq(r);
    return { status: r.rfq.status };
  }

  /**
   * Authenticated inbox. Each reader sees only envelopes addressed to them:
   * the maker gets every quote; an invitee gets its own invitation and quotes, and learns which quote won
   * only if it was theirs.
   */
  async inbox(input: unknown): Promise<InboxItem[]> {
    const q = parse(ReadRequest, input);
    const domain = this.chain(q.chainId);
    this.fresh(q.issuedAt, LIMITS.readWindow);
    const signer = await recover(domain, READ_TYPES, "ReadInbox", {
      reader: q.reader as Address,
      issuedAt: BigInt(q.issuedAt),
    }, q.signature as Hex);
    if (!same(signer, q.reader)) throw new RelayError(401, "signature is not from reader");
    return this.store
      .rfqsFor(q.reader)
      .filter((r) => r.chainId === q.chainId)
      .map((r) => ({ ...view(this.expire(r), q.reader as Address), makerKey: this.store.getKey(r.rfq.maker)?.publicKey }))
      .sort((a, b) => b.rfq.createdAt - a.rfq.createdAt);
  }

  private fresh(issuedAt: number, window: number) {
    const now = this.now();
    if (issuedAt > now + LIMITS.clockSkew || now - issuedAt > window) throw new RelayError(401, "signed request is stale");
  }
}

export type InboxItem = {
  role: "maker" | "invitee";
  rfq: RFQ;
  invitees: Address[];
  invitation?: Invitation;
  quotes: EncryptedQuote[];
  /** Counters the reader sent (maker) or received (quoter). */
  counters: EncryptedCounter[];
  /** quoteIds withdrawn by a revision. */
  replaced: Hex[];
  acceptedQuoteId?: Hex;
  termsHash?: Hex;
  settlementId?: Hex;
  makerKey?: Hex;
};

function view(r: RfqRecord, reader: Address): InboxItem {
  const maker = same(r.rfq.maker, reader);
  const base = { rfq: r.rfq, invitees: r.invitations.map((i) => i.recipient) };
  const counters = r.counters ?? [];
  if (maker) {
    return {
      role: "maker",
      ...base,
      quotes: r.quotes,
      counters,
      replaced: r.replaced ?? [],
      acceptedQuoteId: r.acceptance?.quoteId,
      termsHash: r.acceptance?.termsHash,
      settlementId: r.settlementId,
    };
  }
  const mine = r.quotes.filter((q) => same(q.sender, reader));
  const won = r.acceptance && mine.some((q) => q.quoteId.toLowerCase() === r.acceptance!.quoteId.toLowerCase());
  return {
    role: "invitee",
    ...base,
    invitation: r.invitations.find((i) => same(i.recipient, reader)),
    quotes: mine,
    counters: counters.filter((c) => same(c.recipient, reader)),
    replaced: (r.replaced ?? []).filter((id) => mine.some((q) => q.quoteId.toLowerCase() === id.toLowerCase())),
    acceptedQuoteId: won ? r.acceptance!.quoteId : undefined,
    termsHash: won ? r.acceptance!.termsHash : undefined,
    settlementId: won ? r.settlementId : undefined,
  };
}

function same(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new RelayError(400, `invalid request: ${i ? `${i.path.map(String).join(".")} ${i.message}` : "schema"}`);
  }
  return r.data;
}

async function recover(
  domain: ReturnType<typeof coordinationDomain>,
  types: Record<string, readonly { name: string; type: string }[]>,
  primaryType: string,
  message: Record<string, unknown>,
  signature: Hex,
): Promise<Address> {
  try {
    // EOA signatures. Smart-account (ERC-1271) signers arrive with the M5 agent accounts.
    return await recoverTypedDataAddress({ domain, types, primaryType, message, signature } as Parameters<
      typeof recoverTypedDataAddress
    >[0]);
  } catch {
    throw new RelayError(401, "malformed signature");
  }
}
