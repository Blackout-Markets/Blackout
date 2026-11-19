/**
 * Signed webhooks (brief §11.6). Payloads carry ids and statuses only, never terms, sizes or prices.
 *
 * Delivery: POST JSON `{ id, type, createdAt, chainId, data }` with headers
 *   blackout-webhook-id: <event id>          (stable across retries: receivers dedupe on it)
 *   blackout-signature:  t=<unix>,v1=<hex HMAC-SHA256(secret, `${id}.${t}.${body}`)>
 * Non-2xx or network error -> retried on RETRY_SCHEDULE, then marked failed.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { BILATERAL_ESCROW_ABI } from "@blackout/proofs";
import { keccak256, stringToHex, type Address, type Hex, type PublicClient } from "viem";

export const WEBHOOK_EVENTS = [
  "intent.created",
  "intent.expired",
  "quote.received",
  "quote.countered",
  "quote.accepted",
  "proof.required",
  "proof.verified",
  "settlement.funded",
  "settlement.ready",
  "settlement.finalized",
  "settlement.refunded",
  "policy.denied",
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

/**
 * Turn T1 escrow logs into settlement.* events. Poll-based (works on any RPC); returns `poll` for tests and
 * a stop function. Event ids derive from tx hash + log index, so re-scanning a range never double-sends.
 */
export function watchEscrow(
  hub: WebhookHub,
  opts: { client: PublicClient; escrow: Address; chainId: number; fromBlock: bigint; intervalMs?: number },
) {
  let next = opts.fromBlock;
  const st = { chainId: opts.chainId, escrow: opts.escrow, nextBlock: opts.fromBlock, lastOkAt: 0, lastError: undefined as string | undefined, errors: 0 };
  const poll = async () => {
    try {
      const n = await pollOnce();
      st.nextBlock = next;
      st.lastOkAt = Math.floor(Date.now() / 1000);
      st.lastError = undefined;
      st.errors = 0;
      return n;
    } catch (e) {
      st.lastError = e instanceof Error ? e.message.split("\n")[0] : String(e);
      st.errors++;
      throw e;
    }
  };
  const pollOnce = async () => {
    const head = await opts.client.getBlockNumber({ cacheTime: 0 }); // viem caches the head ~4 s; a stale head skips fresh logs
    if (head < next) return 0;
    const logs = await opts.client.getContractEvents({ address: opts.escrow, abi: BILATERAL_ESCROW_ABI, fromBlock: next, toBlock: head });
    let n = 0;
    for (const l of logs) {
      const a = (l as unknown as { args: Record<string, unknown>; eventName: string }).args;
      const name = (l as unknown as { eventName: string }).eventName;
      const key = `${l.transactionHash}:${l.logIndex}`;
      const base = { settlementId: a.settlementId as Hex, escrow: opts.escrow, txHash: l.transactionHash, blockNumber: Number(l.blockNumber) };
      const id =
        name === "Funded"
          ? hub.emit("settlement.funded", opts.chainId, { ...base, party: a.party }, key)
          : name === "SettlementReceipt"
            ? hub.emit("settlement.finalized", opts.chainId, { ...base, receiptHash: a.receiptHash }, key)
            : name === "Refunded"
              ? hub.emit("settlement.refunded", opts.chainId, base, key)
              : undefined;
      if (id) n++;
    }
    next = head + 1n;
    return n;
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    poll,
    /** Watcher health: next block to scan, last successful poll (unix s), consecutive errors. */
    stats: () => ({ ...st, nextBlock: st.nextBlock.toString() }),
    start() {
      timer ??= setInterval(() => void poll().catch((e) => console.error("webhook watcher", e)), opts.intervalMs ?? 4000);
      (timer as { unref?: () => void }).unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
