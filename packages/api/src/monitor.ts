/**
 * Monitoring (M6c). A set of named checks evaluated on an interval; `snapshot()` backs GET /api/health and every
 * ok <-> failing transition is sent once to an alert sink (Slack/Discord-compatible `{text}` POST, or a callback).
 * Checks only read chain state and in-process counters: no keys, no payloads, no user data in alerts.
 */
import type { Address, PublicClient } from "viem";

import type { TimelockWatcher, WebhookHub } from "./webhooks";

export type Severity = "critical" | "warning";
export type CheckResult = { ok: boolean; detail: string; value?: number | string };
export type Check = { name: string; severity: Severity; run: () => Promise<CheckResult> };
export type CheckState = CheckResult & { name: string; severity: Severity; since: number; checkedAt: number };
export type Alert = { check: string; severity: Severity; state: "firing" | "resolved"; detail: string; at: number };
export type HealthSnapshot = { status: "ok" | "degraded" | "down"; checkedAt: number; checks: CheckState[] };

export type MonitorOptions = {
  checks: Check[];
  /** Called on every transition. Default: nothing (wire `alertWebhook(url)`). */
  onAlert?: (a: Alert) => void | Promise<void>;
  now?: () => number;
  /** A check must fail this many evaluations in a row before it fires (flap guard). Default 2. */
  failAfter?: number;
  timeoutMs?: number;
};

export class Monitor {
  private state = new Map<string, CheckState & { fails: number; firing: boolean }>();
  private timer?: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  constructor(private readonly opts: MonitorOptions) {
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async evaluate(): Promise<HealthSnapshot> {
    const t = this.now();
    await Promise.all(
      this.opts.checks.map(async (c) => {
        let r: CheckResult;
        try {
          r = await Promise.race([
            c.run(),
            new Promise<CheckResult>((_, rej) => setTimeout(() => rej(new Error("check timed out")), this.opts.timeoutMs ?? 5000).unref?.()),
          ]);
        } catch (e) {
          r = { ok: false, detail: e instanceof Error ? e.message.split("\n")[0]! : String(e) };
        }
        const prev = this.state.get(c.name);
        const fails = r.ok ? 0 : (prev?.fails ?? 0) + 1;
        const firing = !r.ok && fails >= (this.opts.failAfter ?? 2);
        const since = prev && prev.ok === r.ok ? prev.since : t;
        this.state.set(c.name, { ...r, name: c.name, severity: c.severity, since, checkedAt: t, fails, firing });
        const wasFiring = prev?.firing ?? false;
        if (firing !== wasFiring)
          await Promise.resolve(this.opts.onAlert?.({ check: c.name, severity: c.severity, state: firing ? "firing" : "resolved", detail: r.detail, at: t })).catch(
            (e) => console.error("alert sink", e),
          );
      }),
    );
    return this.snapshot();
  }

  snapshot(): HealthSnapshot {
    const checks = [...this.state.values()].map(({ fails: _f, firing: _x, ...c }) => c);
    const failing = [...this.state.values()].filter((c) => c.firing);
    const status = failing.some((c) => c.severity === "critical") ? "down" : failing.length ? "degraded" : "ok";
    return { status, checkedAt: Math.max(0, ...checks.map((c) => c.checkedAt)), checks };
  }

  start(intervalMs = 30_000) {
    void this.evaluate();
    this.timer ??= setInterval(() => void this.evaluate(), intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** POST `{text, alert}` to a Slack/Discord-style incoming webhook. */
export const alertWebhook =
  (url: string, fetchFn: typeof fetch = fetch, label = "blackout") =>
  async (a: Alert) => {
    const icon = a.state === "resolved" ? "RESOLVED" : a.severity === "critical" ? "CRITICAL" : "WARNING";
    const text = `[${label}] ${icon} ${a.check}: ${a.detail}`;
    await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, content: text, alert: a }), signal: AbortSignal.timeout(5000) });
  };

// ---- built-in checks -------------------------------------------------------------------------------------------

/** RPC answers and the head is fresh (a stalled sequencer or a lagging node both show up as an old head). */
export const rpcCheck = (chainId: number, client: PublicClient, maxHeadAgeSec = 120, now = () => Math.floor(Date.now() / 1000)): Check => ({
  name: `rpc:${chainId}`,
  severity: "critical",
  run: async () => {
    const b = await client.getBlock({ blockTag: "latest" });
    const age = now() - Number(b.timestamp);
    return { ok: age <= maxHeadAgeSec, detail: `head ${b.number} is ${age}s old (max ${maxHeadAgeSec}s)`, value: age };
  },
});

/** Deployed contract still has code at the recorded address (catches a wrong deployment file or a reset chain). */
export const codeCheck = (chainId: number, client: PublicClient, name: string, address: Address): Check => ({
  name: `code:${chainId}:${name}`,
  severity: "critical",
  run: async () => {
    const code = await client.getCode({ address });
    const ok = !!code && code !== "0x";
    return { ok, detail: ok ? `${name} ${address} has code` : `${name} ${address} has no code` };
  },
});

/** Escrow log watcher keeps polling (webhooks for settlements depend on it). */
export const watcherCheck = (
  watcher: { stats: () => { kind?: string; chainId: number; lastOkAt: number; lastError?: string; errors: number; nextBlock: string } },
  maxSilenceSec = 120,
  now = () => Math.floor(Date.now() / 1000),
): Check => {
  const { chainId, kind } = watcher.stats();
  return {
    name: kind ? `watcher:${chainId}:${kind}` : `watcher:${chainId}`,
    severity: "warning",
    run: async () => {
      const s = watcher.stats();
      const silent = s.lastOkAt ? now() - s.lastOkAt : Infinity;
      const ok = silent <= maxSilenceSec;
      return { ok, detail: ok ? `polling, next block ${s.nextBlock}` : `no successful poll for ${s.lastOkAt ? `${silent}s` : "ever"}${s.lastError ? `: ${s.lastError}` : ""}`, value: s.errors };
    },
  };
};

/** Webhook deliveries are not piling up or dead-lettering. */
export const webhookCheck = (hub: WebhookHub, opts: { maxFailed?: number; maxPendingAgeSec?: number } = {}): Check => ({
  name: "webhooks",
  severity: "warning",
  run: async () => {
    const s = hub.stats();
    const maxFailed = opts.maxFailed ?? 10;
    const maxAge = opts.maxPendingAgeSec ?? 3600;
    const ok = s.failed <= maxFailed && s.oldestPendingSec <= maxAge;
    return { ok, detail: `${s.subscriptions} subs, ${s.pending} pending (oldest ${s.oldestPendingSec}s), ${s.failed} failed`, value: s.failed };
  },
});

/**
 * Escrow solvency spot check: the escrow's balance of each token must cover `minimum()` (e.g. the open deposits
 * the app knows about). A shortfall means funds left the escrow outside the settle/refund paths.
 */
export const balanceFloorCheck = (chainId: number, client: PublicClient, holder: Address, token: Address, minimum: () => Promise<bigint>, label: string): Check => ({
  name: `solvency:${chainId}:${label}`,
  severity: "critical",
  run: async () => {
    const [bal, min] = await Promise.all([
      client.readContract({ address: token, abi: [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] }] as const, functionName: "balanceOf", args: [holder] }),
      minimum(),
    ]);
    return { ok: bal >= min, detail: `${label} held ${bal}, owed ${min}`, value: (bal - min).toString() };
  },
});

const TIMELOCK_READ_ABI = [
  { type: "function", name: "getTimestamp", stateMutability: "view", inputs: [{ name: "id", type: "bytes32" }], outputs: [{ type: "uint256" }] },
] as const;

/**
 * governance:<chain> (M7b). Warning while any timelocked change is queued: it fires once when a change is
 * scheduled and resolves once it is executed or cancelled. Each op is re-read from the timelock
 * (0 = cancelled, 1 = done), so a missed log cannot leave a stale entry.
 */
export function governanceCheck(chainId: number, client: PublicClient, w: TimelockWatcher, now = () => Math.floor(Date.now() / 1000)): Check {
  return {
    name: `governance:${chainId}`,
    severity: "warning",
    async run() {
      const live: { target: string; selector: string; readyAt: number }[] = [];
      for (const op of w.pending()) {
        const ts = Number(await client.readContract({ address: w.timelock, abi: TIMELOCK_READ_ABI, functionName: "getTimestamp", args: [op.id] }));
        if (ts > 1) live.push({ target: op.target, selector: op.selector, readyAt: ts });
      }
      if (!live.length) return { ok: true, detail: "no queued governance change", value: 0 };
      live.sort((a, b) => a.readyAt - b.readyAt);
      const t = now();
      const list = live.map((o) => `${o.selector} on ${o.target} ${o.readyAt <= t ? "READY" : `in ${o.readyAt - t}s`}`).join("; ");
      return { ok: false, detail: `${live.length} queued: ${list}`, value: live.length };
    },
  };
}
