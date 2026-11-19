import { describe, expect, it } from "vitest";
import { alertWebhook, Monitor, watcherCheck, webhookCheck, WebhookHub, type Alert, type CheckResult } from "../src/index";

describe("Monitor", () => {
  it("fires once after failAfter consecutive failures, resolves once, and reports status by severity", async () => {
    const alerts: Alert[] = [];
    let crit: CheckResult = { ok: true, detail: "fine" };
    let warn: CheckResult = { ok: true, detail: "fine" };
    let t = 1000;
    const m = new Monitor({
      now: () => t,
      onAlert: (a) => void alerts.push(a),
      checks: [
        { name: "rpc", severity: "critical", run: async () => crit },
        { name: "hooks", severity: "warning", run: async () => warn },
      ],
    });
    expect((await m.evaluate()).status).toBe("ok");

    crit = { ok: false, detail: "head 300s old" };
    t += 30;
    expect((await m.evaluate()).status).toBe("ok"); // one failure is a flap, not an alert
    expect(alerts).toHaveLength(0);
    t += 30;
    expect((await m.evaluate()).status).toBe("down");
    t += 30;
    await m.evaluate(); // still failing: no repeat
    expect(alerts).toEqual([{ check: "rpc", severity: "critical", state: "firing", detail: "head 300s old", at: 1060 }]);

    crit = { ok: true, detail: "fine" };
    warn = { ok: false, detail: "12 failed" };
    t += 30;
    await m.evaluate();
    t += 30;
    const s = await m.evaluate();
    expect(s.status).toBe("degraded");
    expect(alerts.map((a) => `${a.check}:${a.state}`)).toEqual(["rpc:firing", "rpc:resolved", "hooks:firing"]);
    expect(s.checks.find((c) => c.name === "rpc")).toMatchObject({ ok: true, since: 1120 });
  });

  it("treats a throwing or hanging check as failing", async () => {
    const m = new Monitor({
      failAfter: 1,
      timeoutMs: 50,
      checks: [
        { name: "boom", severity: "warning", run: async () => { throw new Error("rpc 502\nstack"); } },
        { name: "hang", severity: "critical", run: () => new Promise<CheckResult>(() => undefined) },
      ],
    });
    const s = await m.evaluate();
    expect(s.status).toBe("down");
    expect(s.checks.map((c) => c.detail).sort()).toEqual(["check timed out", "rpc 502"]);
  });

  it("alertWebhook posts a Slack/Discord-compatible body", async () => {
    const sent: { url: string; body: string }[] = [];
    const sink = alertWebhook("https://hooks.test/x", (async (url: string, init: RequestInit) => {
      sent.push({ url, body: String(init.body) });
      return new Response(null, { status: 204 });
    }) as typeof fetch);
    await sink({ check: "rpc:46630", severity: "critical", state: "firing", detail: "head 300s old", at: 1 });
    const b = JSON.parse(sent[0]!.body);
    expect(b.text).toBe("[blackout] CRITICAL rpc:46630: head 300s old");
    expect(b.content).toBe(b.text);
  });
});

describe("built-in checks", () => {
  it("watcherCheck fails when the watcher has never polled or went silent", async () => {
    let st = { chainId: 31337, lastOkAt: 0, errors: 3, nextBlock: "10", lastError: "fetch failed" as string | undefined };
    let t = 5000;
    const c = watcherCheck({ stats: () => st }, 120, () => t);
    expect(await c.run()).toMatchObject({ ok: false, detail: "no successful poll for ever: fetch failed" });
    st = { ...st, lastOkAt: 4950, errors: 0, lastError: undefined };
    expect((await c.run()).ok).toBe(true);
    t = 4950 + 121;
    expect((await c.run()).ok).toBe(false);
  });

  it("webhookCheck reads hub stats (failed deliveries after the retry schedule)", async () => {
    let t = 1_800_000_000;
    const hub = new WebhookHub({ allowInsecure: true, now: () => t, fetch: (async () => new Response(null, { status: 500 })) as typeof fetch });
    hub.subscribe("alice", "http://a.test/hook", ["settlement.funded"]);
    hub.emit("settlement.funded", 31337, { settlementId: "0x01" }, "tx:0");
    const c = webhookCheck(hub, { maxFailed: 0 });
    expect(await c.run()).toMatchObject({ ok: true, detail: "1 subs, 1 pending (oldest 0s), 0 failed" });
    for (let i = 0; i < 5; i++) {
      await hub.flush();
      t += 2000;
    }
    expect(hub.stats()).toMatchObject({ pending: 0, failed: 1 });
    expect((await c.run()).ok).toBe(false);
  });
});
