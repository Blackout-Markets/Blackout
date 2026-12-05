/**
 * Signed webhooks. Payloads carry ids and statuses only, never terms, sizes or prices.
 *
 * Delivery: POST JSON `{ id, type, createdAt, chainId, data }` with headers
 *   blackout-webhook-id: <event id>          (stable across retries: receivers dedupe on it)
 *   blackout-signature:  t=<unix>,v1=<hex HMAC-SHA256(secret, `${id}.${t}.${body}`)>
 * Non-2xx or network error -> retried on RETRY_SCHEDULE, then marked failed.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { BILATERAL_ESCROW_ABI, scanLogs } from "@blackout/proofs";
import { decodeFunctionData, getAddress, keccak256, parseAbi, slice, stringToHex, type Abi, type Address, type Hex, type PublicClient } from "viem";

export const WEBHOOK_EVENTS = [
  "intent.created",
  "intent.expired",
  "quote.received",
  "quote.countered",
  "quote.accepted",
  "proof.required",
  "proof.requested",
  "proof.verified",
  "proof.failed",
  "proof.registered",
  "proof.consumed",
  "agent.session_unlocked_by_proof",
  "settlement.proof_requirement_met",
  "settlement.proof_requirement_failed",
  "settlement.funded",
  "settlement.ready",
  "settlement.finalized",
  "settlement.refunded",
  "policy.denied",
  "session.granted",
  "session.revoked",
  "session.executed",
  "shielded.commitment",
  "shielded.nullifier",
  "governance.scheduled",
  "governance.executed",
  "governance.cancelled",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number] | "webhook.test";

export type WebhookEvent = { id: Hex; type: WebhookEventType; createdAt: number; chainId: number; data: Record<string, unknown> };
export type Subscription = { id: string; owner: string; url: string; events: WebhookEventType[]; createdAt: number; secret: string };
export type Delivery = {
  eventId: Hex;
  subscriptionId: string;
  type: WebhookEventType;
  attempts: number;
  status: "pending" | "delivered" | "failed";
  nextAt: number;
  lastError?: string;
  lastStatus?: number;
};

/** Seconds after the first attempt fails; length = number of retries. */
export const RETRY_SCHEDULE = [10, 60, 300, 1800];
const MAX_SUBS_PER_OWNER = 10;

export function signWebhook(secret: string, id: string, t: number, body: string): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${id}.${t}.${body}`).digest("hex")}`;
}

/** Receiver side. Rejects stale timestamps (replay) and any mismatch; constant-time compare. */
export function verifyWebhook(opts: { secret: string; id: string; body: string; signature: string; toleranceSec?: number; now?: number }): boolean {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(opts.signature);
  if (!m) return false;
  const t = Number(m[1]);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSec ?? 300)) return false;
  const want = Buffer.from(signWebhook(opts.secret, opts.id, t, opts.body).split("v1=")[1]!, "hex");
  const got = Buffer.from(m[2]!, "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

export type HubOptions = {
  fetch?: typeof fetch;
  now?: () => number; // unix seconds
  /** Allow http:// and private hosts (local dev / tests only). */
  allowInsecure?: boolean;
  timeoutMs?: number;
};

export class WebhookError extends Error {}

export class WebhookHub {
  private subs = new Map<string, Subscription>();
  private queue: Delivery[] = [];
  private events = new Map<Hex, WebhookEvent>();
  private timer?: ReturnType<typeof setInterval>;
  private flushing?: Promise<number>;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly opts: HubOptions = {}) {
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  }

  subscribe(owner: string, url: string, events: string[]): Subscription {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new WebhookError("url is not a URL");
    }
    if (!this.opts.allowInsecure) {
      if (u.protocol !== "https:") throw new WebhookError("webhook url must be https");
      if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[::1\]|169\.254\.)/.test(u.hostname))
        throw new WebhookError("webhook url must be a public host");
    } else if (!/^https?:$/.test(u.protocol)) throw new WebhookError("webhook url must be http(s)");
    if (!Array.isArray(events) || events.length === 0) throw new WebhookError("events must be a non-empty array");
    const bad = events.find((e) => !(WEBHOOK_EVENTS as readonly string[]).includes(e));
    if (bad) throw new WebhookError(`unknown event ${bad}`);
    if (this.list(owner).length >= MAX_SUBS_PER_OWNER) throw new WebhookError(`at most ${MAX_SUBS_PER_OWNER} webhooks per key`);
    const s: Subscription = {
      id: `wh_${randomBytes(8).toString("hex")}`,
      owner,
      url: u.toString(),
      events: [...new Set(events)] as WebhookEventType[],
      createdAt: this.now(),
      secret: `whsec_${randomBytes(32).toString("hex")}`,
    };
    this.subs.set(s.id, s);
    return s;
  }

  list(owner: string): Omit<Subscription, "secret">[] {
    return [...this.subs.values()].filter((s) => s.owner === owner).map(({ secret: _s, ...rest }) => rest);
  }

  remove(owner: string, id: string): boolean {
    const s = this.subs.get(id);
    if (!s || s.owner !== owner) return false;
    this.subs.delete(id);
    this.queue = this.queue.filter((d) => d.subscriptionId !== id || d.status !== "pending");
    return true;
  }

  deliveries(owner: string, id: string): Delivery[] | undefined {
    const s = this.subs.get(id);
    if (!s || s.owner !== owner) return undefined;
    return this.queue.filter((d) => d.subscriptionId === id).slice(-100);
  }

  /**
   * Queue an event for every matching subscription. `dedupeKey` makes the event id deterministic
   * (e.g. tx hash + log index), so the same fact emitted twice (watcher restart, replayed request) is sent once.
   */
  emit(type: WebhookEventType, chainId: number, data: Record<string, unknown>, dedupeKey: string, only?: string): Hex | undefined {
    const id = keccak256(stringToHex(`${type}|${chainId}|${dedupeKey}`));
    if (this.events.has(id)) return undefined;
    const ev: WebhookEvent = { id, type, createdAt: this.now(), chainId, data };
    this.events.set(id, ev);
    for (const s of this.subs.values()) {
      if (only ? s.id !== only : !s.events.includes(type)) continue;
      this.queue.push({ eventId: id, subscriptionId: s.id, type, attempts: 0, status: "pending", nextAt: ev.createdAt });
    }
    this.prune();
    return id;
  }

  /** Send everything due now. Safe to call concurrently (calls coalesce). Returns deliveries attempted. */
  flush(): Promise<number> {
    this.flushing ??= this.flushOnce().finally(() => (this.flushing = undefined));
    return this.flushing;
  }

  start(intervalMs = 2000) {
    this.timer ??= setInterval(() => void this.flush(), intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Queue health for monitoring (no secrets, no payloads). */
  stats() {
    const t = this.now();
    let pending = 0, delivered = 0, failed = 0, oldestPendingSec = 0;
    for (const d of this.queue) {
      if (d.status === "pending") {
        pending++;
        const ev = this.events.get(d.eventId);
        if (ev) oldestPendingSec = Math.max(oldestPendingSec, t - ev.createdAt);
      } else if (d.status === "delivered") delivered++;
      else failed++;
    }
    return { subscriptions: this.subs.size, pending, delivered, failed, oldestPendingSec };
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async flushOnce(): Promise<number> {
    const t = this.now();
    const due = this.queue.filter((d) => d.status === "pending" && d.nextAt <= t);
    await Promise.all(due.map((d) => this.attempt(d)));
    return due.length;
  }

  private async attempt(d: Delivery) {
    const s = this.subs.get(d.subscriptionId);
    const ev = this.events.get(d.eventId);
    if (!s || !ev) {
      d.status = "failed";
      d.lastError = "subscription removed";
      return;
    }
    const body = JSON.stringify(ev);
    const t = this.now();
    d.attempts++;
    try {
      const r = await this.fetchFn(s.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "blackout-webhooks/1",
          "blackout-webhook-id": ev.id,
          "blackout-signature": signWebhook(s.secret, ev.id, t, body),
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 5000),
      });
      d.lastStatus = r.status;
      if (r.status >= 200 && r.status < 300) {
        d.status = "delivered";
        d.lastError = undefined;
        return;
      }
      d.lastError = `HTTP ${r.status}`;
    } catch (e) {
      d.lastError = e instanceof Error ? e.message : String(e);
    }
    const wait = RETRY_SCHEDULE[d.attempts - 1];
    if (wait === undefined) d.status = "failed";
    else d.nextAt = t + wait;
  }

  private prune() {
    if (this.queue.length > 10_000) this.queue = this.queue.filter((d) => d.status === "pending").slice(-10_000);
    if (this.events.size > 50_000) {
      const live = new Set(this.queue.map((d) => d.eventId));
      for (const id of this.events.keys()) if (!live.has(id)) this.events.delete(id);
    }
  }
}

type RawLog = { args: Record<string, unknown>; eventName: string; transactionHash: Hex; logIndex: number; blockNumber: bigint; address: Address };
/** Map one decoded log to a webhook event (or skip it). Payloads: ids, addresses and hashes only. */
export type LogMapper = (log: RawLog, base: { txHash: Hex; blockNumber: number }) => [WebhookEventType, Record<string, unknown>] | undefined;

/**
 * Poll-based log watcher (works on any RPC). Event ids derive from type + tx hash + log index, so re-scanning
 * a range never double-sends. `stats()` feeds the monitor's watcher check.
 */
export function watchLogs(
  hub: WebhookHub,
  opts: {
    client: PublicClient;
    address: Address | Address[];
    abi: Abi;
    chainId: number;
    fromBlock: bigint;
    kind: string;
    map: LogMapper;
    intervalMs?: number;
    /** Max blocks per eth_getLogs request (provider cap; Alchemy free tier = 10). */
    logRange?: bigint;
    /** Max blocks one poll advances; a watcher far behind catches up over several polls. */
    maxBlocksPerPoll?: bigint;
  },
) {
  let next = opts.fromBlock;
  const st = { kind: opts.kind, chainId: opts.chainId, nextBlock: opts.fromBlock, lastOkAt: 0, lastError: undefined as string | undefined, errors: 0, emitted: 0 };
  const pollOnce = async () => {
    const head = await opts.client.getBlockNumber({ cacheTime: 0 }); // viem caches the head ~4 s; a stale head skips fresh logs
    if (head < next) return 0;
    const span = opts.maxBlocksPerPoll ?? 5_000n;
    const to = head - next + 1n > span ? next + span - 1n : head;
    const logs = await scanLogs<RawLog>({
      client: opts.client,
      fromBlock: next,
      toBlock: to,
      maxRange: opts.logRange,
      fetch: async (range) =>
        (await opts.client.getContractEvents({ address: opts.address, abi: opts.abi, ...range })) as unknown as RawLog[],
    });
    let n = 0;
    for (const l of logs) {
      const m = opts.map(l, { txHash: l.transactionHash, blockNumber: Number(l.blockNumber) });
      if (m && hub.emit(m[0], opts.chainId, m[1], `${l.transactionHash}:${l.logIndex}`)) n++;
    }
    next = to + 1n;
    return n;
  };
  const poll = async () => {
    try {
      const n = await pollOnce();
      st.nextBlock = next;
      st.lastOkAt = Math.floor(Date.now() / 1000);
      st.lastError = undefined;
      st.errors = 0;
      st.emitted += n;
      return n;
    } catch (e) {
      st.lastError = e instanceof Error ? e.message.split("\n")[0] : String(e);
      st.errors++;
      throw e;
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    poll,
    /** Watcher health: next block to scan, last successful poll (unix s), consecutive errors. */
    stats: () => ({ ...st, nextBlock: st.nextBlock.toString() }),
    start() {
      timer ??= setInterval(() => void poll().catch((e) => console.error(`${opts.kind} watcher`, e)), opts.intervalMs ?? 4000);
      (timer as { unref?: () => void }).unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
export type LogWatcher = ReturnType<typeof watchLogs>;

type WatchOpts = { client: PublicClient; chainId: number; fromBlock: bigint; intervalMs?: number; logRange?: bigint; maxBlocksPerPoll?: bigint };

/** T1 escrow logs -> settlement.funded / finalized / refunded. */
export function watchEscrow(hub: WebhookHub, opts: WatchOpts & { escrow: Address }) {
  return watchLogs(hub, {
    ...opts,
    kind: "escrow",
    address: opts.escrow,
    abi: BILATERAL_ESCROW_ABI as Abi,
    map: (l, b) => {
      const base = { settlementId: l.args.settlementId as Hex, escrow: opts.escrow, ...b };
      if (l.eventName === "Funded") return ["settlement.funded", { ...base, party: l.args.party }];
      if (l.eventName === "SettlementReceipt") return ["settlement.finalized", { ...base, receiptHash: l.args.receiptHash }];
      if (l.eventName === "Refunded") return ["settlement.refunded", base];
      return undefined;
    },
  });
}

export const SHIELDED_VAULT_EVENTS_ABI = parseAbi([
  "event NewCommitment(bytes32 indexed commitment, uint256 indexed index, bytes encryptedOutput)",
  "event NewNullifier(bytes32 indexed nullifier)",
]);

/**
 * T3 vault logs -> shielded.commitment / shielded.nullifier. Only public on-chain values (commitment + leaf
 * index, nullifier); the encrypted note is not forwarded, so a receiver learns nothing the chain does not show.
 */
export function watchVault(hub: WebhookHub, opts: WatchOpts & { vault: Address }) {
  return watchLogs(hub, {
    ...opts,
    kind: "vault",
    address: opts.vault,
    abi: SHIELDED_VAULT_EVENTS_ABI,
    map: (l, b) => {
      const base = { vault: opts.vault, ...b };
      if (l.eventName === "NewCommitment") return ["shielded.commitment", { ...base, commitment: l.args.commitment, index: Number(l.args.index) }];
      if (l.eventName === "NewNullifier") return ["shielded.nullifier", { ...base, nullifier: l.args.nullifier }];
      return undefined;
    },
  });
}

export const ZKPASS_EVENTS_ABI = parseAbi([
  "event ProofRegistered(bytes32 indexed receiptId, bytes32 indexed binding, bytes32 indexed schemaId, address subject, address consumer, bytes32 taskId)",
  "event ProofConsumed(bytes32 indexed receiptId, address indexed consumer)",
]);

/** ExternalProofRegistry logs -> proof.registered / proof.consumed (ids and hashes only; no source data exists on chain). */
export function watchExternalProofs(hub: WebhookHub, opts: WatchOpts & { registry: Address }) {
  return watchLogs(hub, {
    ...opts,
    kind: "zkpass",
    address: opts.registry,
    abi: ZKPASS_EVENTS_ABI,
    map: (l, b) => {
      const base = { provider: "zkpass", registry: opts.registry, receiptId: l.args.receiptId, ...b };
      if (l.eventName === "ProofRegistered")
        return ["proof.registered", { ...base, binding: l.args.binding, schemaId: l.args.schemaId, subject: l.args.subject, consumer: l.args.consumer }];
      if (l.eventName === "ProofConsumed") return ["proof.consumed", { ...base, consumer: l.args.consumer }];
      return undefined;
    },
  });
}

export const AGENT_PROOF_GATE_EVENTS_ABI = parseAbi(["event SessionUnlockedByProof(address indexed agent, bytes32 indexed receiptId, uint64 grant)"]);

/** AgentProofGate logs -> agent.session_unlocked_by_proof. Explicit gate list (topic-only filters are spoofable). */
export function watchProofGates(hub: WebhookHub, opts: WatchOpts & { gates: Address[] }) {
  return watchLogs(hub, {
    ...opts,
    kind: "proof-gates",
    address: opts.gates,
    abi: AGENT_PROOF_GATE_EVENTS_ABI,
    map: (l, b) =>
      l.eventName === "SessionUnlockedByProof"
        ? ["agent.session_unlocked_by_proof", { gate: getAddress(l.address), agent: l.args.agent, receiptId: l.args.receiptId, grant: Number(l.args.grant), ...b }]
        : undefined,
  });
}

export const AGENT_ACCOUNT_EVENTS_ABI = parseAbi([
  "event SessionGranted(address indexed agent, uint64 epoch, bytes32 indexed policyHash, uint48 validAfter, uint48 validUntil)",
  "event SessionRevoked(address indexed agent, uint64 epoch)",
  "event SessionExecuted(address indexed agent, bytes32 indexed policyHash, address indexed target, bytes4 selector)",
]);

/**
 * AgentAccount logs -> session.granted / revoked / executed. Watches an explicit account list: filtering by
 * topic alone would let any contract spoof session events.
 */
export function watchAgentAccounts(hub: WebhookHub, opts: WatchOpts & { accounts: Address[] }) {
  return watchLogs(hub, {
    ...opts,
    kind: "agents",
    address: opts.accounts,
    abi: AGENT_ACCOUNT_EVENTS_ABI,
    map: (l, b) => {
      const base = { account: getAddress(l.address), agent: l.args.agent, ...b };
      if (l.eventName === "SessionGranted")
        return ["session.granted", { ...base, epoch: Number(l.args.epoch), policyHash: l.args.policyHash, validAfter: Number(l.args.validAfter), validUntil: Number(l.args.validUntil) }];
      if (l.eventName === "SessionRevoked") return ["session.revoked", { ...base, epoch: Number(l.args.epoch) }];
      if (l.eventName === "SessionExecuted") return ["session.executed", { ...base, policyHash: l.args.policyHash, target: l.args.target, selector: l.args.selector }];
      return undefined;
    },
  });
}

export const TIMELOCK_EVENTS_ABI = parseAbi([
  "event CallScheduled(bytes32 indexed id, uint256 indexed index, address target, uint256 value, bytes data, bytes32 predecessor, uint256 delay)",
  "event CallExecuted(bytes32 indexed id, uint256 indexed index, address target, uint256 value, bytes data)",
  "event Cancelled(bytes32 indexed id)",
]);
export const ADMIN_GATE_ABI = parseAbi(["function execute(address target, bytes data) returns (bytes)"]);

/** What a queued call does: AdminGate.execute(target, data) is unwrapped to the managed contract + selector. */
export function describeTimelockCall(target: Address, data: Hex) {
  try {
    const { args } = decodeFunctionData({ abi: ADMIN_GATE_ABI, data });
    const inner = args[1];
    return { via: getAddress(target), target: getAddress(args[0]), selector: inner.length >= 10 ? slice(inner, 0, 4) : "0x", data: inner };
  } catch {
    return { via: undefined, target: getAddress(target), selector: data.length >= 10 ? slice(data, 0, 4) : "0x", data };
  }
}

export type PendingOp = { id: Hex; target: Address; selector: Hex; delay: number; scheduledBlock: number; txHash: Hex };

/**
 * TimelockController logs (M7b) -> governance.scheduled / executed / cancelled. Every loosening change on the
 * BLACKOUT contracts is queued here first, so subscribers see it for the whole delay. `pending()` is the queue
 * as seen from logs; `governanceCheck` confirms it against the timelock's own state.
 */
export function watchTimelock(hub: WebhookHub, opts: WatchOpts & { timelock: Address }) {
  const pending = new Map<Hex, PendingOp>();
  const w = watchLogs(hub, {
    ...opts,
    kind: "timelock",
    address: opts.timelock,
    abi: TIMELOCK_EVENTS_ABI,
    map: (l, b) => {
      const base = { timelock: getAddress(opts.timelock), id: l.args.id as Hex, ...b };
      if (l.eventName === "CallScheduled") {
        const d = describeTimelockCall(l.args.target as Address, l.args.data as Hex);
        const delay = Number(l.args.delay);
        if (!pending.has(base.id)) pending.set(base.id, { id: base.id, target: d.target, selector: d.selector, delay, scheduledBlock: b.blockNumber, txHash: b.txHash });
        return ["governance.scheduled", { ...base, index: Number(l.args.index), via: d.via, target: d.target, selector: d.selector, data: d.data, value: String(l.args.value), delay }];
      }
      if (l.eventName === "CallExecuted") {
        pending.delete(base.id);
        const d = describeTimelockCall(l.args.target as Address, l.args.data as Hex);
        return ["governance.executed", { ...base, index: Number(l.args.index), via: d.via, target: d.target, selector: d.selector }];
      }
      if (l.eventName === "Cancelled") {
        pending.delete(base.id);
        return ["governance.cancelled", base];
      }
      return undefined;
    },
  });
  return { ...w, timelock: opts.timelock, pending: () => [...pending.values()] };
}
export type TimelockWatcher = ReturnType<typeof watchTimelock>;
