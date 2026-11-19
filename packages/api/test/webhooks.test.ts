import { CoordinationRelay } from "@blackout/private-rfq";
import { describe, expect, it } from "vitest";
import { createApi, RETRY_SCHEDULE, signWebhook, verifyWebhook, WebhookHub } from "../src/index";

type Sent = { url: string; headers: Record<string, string>; body: string };
const setup = (status: () => number = () => 200) => {
  let t = 1_800_000_000;
  const sent: Sent[] = [];
  const hub = new WebhookHub({
    allowInsecure: true,
    now: () => t,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response(null, { status: status() });
    }) as typeof fetch,
  });
  return { hub, sent, tick: (s: number) => (t += s), now: () => t };
};

describe("webhook signing", () => {
  it("verifies its own signature and rejects tampering, other secrets and stale timestamps", () => {
    const sig = signWebhook("whsec_a", "0xid", 1000, '{"a":1}');
    expect(verifyWebhook({ secret: "whsec_a", id: "0xid", body: '{"a":1}', signature: sig, now: 1100 })).toBe(true);
    expect(verifyWebhook({ secret: "whsec_a", id: "0xid", body: '{"a":2}', signature: sig, now: 1100 })).toBe(false);
    expect(verifyWebhook({ secret: "whsec_b", id: "0xid", body: '{"a":1}', signature: sig, now: 1100 })).toBe(false);
    expect(verifyWebhook({ secret: "whsec_a", id: "0xother", body: '{"a":1}', signature: sig, now: 1100 })).toBe(false);
    expect(verifyWebhook({ secret: "whsec_a", id: "0xid", body: '{"a":1}', signature: sig, now: 1000 + 301 })).toBe(false);
  });
});

describe("WebhookHub", () => {
  it("delivers signed events once per event id, only to subscribers of that type", async () => {
    const { hub, sent, now } = setup();
    const a = hub.subscribe("alice", "http://a.test/hook", ["settlement.funded"]);
    hub.subscribe("bob", "http://b.test/hook", ["quote.received"]);
    const id = hub.emit("settlement.funded", 31337, { settlementId: "0x01" }, "tx:0");
    expect(hub.emit("settlement.funded", 31337, { settlementId: "0x01" }, "tx:0")).toBeUndefined(); // dedupe
    await hub.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("http://a.test/hook");
    expect(sent[0]!.headers["blackout-webhook-id"]).toBe(id);
    expect(verifyWebhook({ secret: a.secret, id: id!, body: sent[0]!.body, signature: sent[0]!.headers["blackout-signature"]!, now: now() })).toBe(true);
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ id, type: "settlement.funded", chainId: 31337, data: { settlementId: "0x01" } });
    expect(hub.deliveries("alice", a.id)![0]).toMatchObject({ status: "delivered", attempts: 1 });
  });

  it("retries on failure with the same event id, then gives up", async () => {
    const { hub, sent, tick } = setup(() => 500);
    const a = hub.subscribe("alice", "http://a.test/hook", ["quote.accepted"]);
    hub.emit("quote.accepted", 1, { rfqId: "0x02" }, "k");
    await hub.flush();
    expect(await hub.flush()).toBe(0); // not due yet
    for (const w of RETRY_SCHEDULE) {
      tick(w);
      await hub.flush();
    }
    expect(sent).toHaveLength(1 + RETRY_SCHEDULE.length);
    expect(new Set(sent.map((s) => s.headers["blackout-webhook-id"])).size).toBe(1);
    expect(hub.deliveries("alice", a.id)![0]).toMatchObject({ status: "failed", lastError: "HTTP 500" });
  });

  it("refuses unknown events and, in production mode, non-https/private urls", () => {
    const strict = new WebhookHub();
    expect(() => strict.subscribe("x", "http://example.com/h", ["quote.received"])).toThrow(/https/);
    expect(() => strict.subscribe("x", "https://127.0.0.1/h", ["quote.received"])).toThrow(/public/);
    expect(() => strict.subscribe("x", "https://example.com/h", ["nope"])).toThrow(/unknown event/);
    expect(strict.subscribe("x", "https://example.com/h", ["quote.received"]).secret).toMatch(/^whsec_[0-9a-f]{64}$/);
  });
});

describe("REST v1 /webhooks, API keys, rate limit", () => {
  const make = (rateLimit?: { keyed?: number; anonymous?: number }) => {
    const env = setup();
    const api = createApi({
      relay: new CoordinationRelay({ chainIds: [31337] }),
      defaultChainId: 31337,
      chainIds: [31337],
      markets: () => [],
      escrow: async () => undefined,
      client: () => undefined,
      receipt: async () => ({ ok: false, status: 404, error: "none" }),
      webhooks: env.hub,
      apiKeys: { "bk_alice": "alice", "bk_bob": "bob" },
      rateLimit,
      now: env.now,
    });
    const call = (method: string, path: string, key?: string, body?: unknown, headers: Record<string, string> = {}) =>
      api(
        new Request(`http://x/api/v1/${path}`, {
          method,
          headers: { ...(key ? { "x-api-key": key } : {}), ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
    return { ...env, call };
  };

  it("subscribe/list/test/delete are scoped to the key; the secret is returned once", async () => {
    const { call, sent } = make();
    expect((await call("POST", "webhooks", undefined, { url: "http://a.test", events: ["quote.received"] })).status).toBe(401);
    expect((await call("GET", "webhooks", "bk_nope")).status).toBe(401);
    const sub = (await (await call("POST", "webhooks", "bk_alice", { url: "http://a.test/h", events: ["quote.received", "policy.denied"] })).json()) as any;
    expect(sub.secret).toMatch(/^whsec_/);
    const list = (await (await call("GET", "webhooks", "bk_alice")).json()) as any;
    expect(list).toHaveLength(1);
    expect(list[0].secret).toBeUndefined();
    expect(await (await call("GET", "webhooks", "bk_bob")).json()).toEqual([]);
    expect((await call("DELETE", `webhooks/${sub.id}`, "bk_bob")).status).toBe(404);
    const t = (await (await call("POST", `webhooks/${sub.id}/test`, "bk_alice")).json()) as any;
    expect(t.deliveries[0].status).toBe("delivered");
    expect(verifyWebhook({ secret: sub.secret, id: t.eventId, body: sent[0]!.body, signature: sent[0]!.headers["blackout-signature"]!, now: JSON.parse(sent[0]!.body).createdAt })).toBe(true);
    expect((await call("POST", "webhooks", "bk_alice", { url: "http://a.test/h", events: ["bogus"] })).status).toBe(400);
    expect((await call("DELETE", `webhooks/${sub.id}`, "bk_alice")).status).toBe(200);
    expect(await (await call("GET", "webhooks", "bk_alice")).json()).toEqual([]);
  });

  it("writes need a key once keys are configured; reads do not", async () => {
    const { call } = make();
    expect((await call("GET", "")).status).toBe(200);
    expect((await call("POST", "rfqs", undefined, {})).status).toBe(401);
    expect((await call("POST", "rfqs", "bk_alice", {})).status).toBe(400); // past auth, relay rejects body
  });

  it("rate limits per key and per ip, refilling over time", async () => {
    const { call, tick } = make({ keyed: 3, anonymous: 2 });
    for (let i = 0; i < 3; i++) expect((await call("GET", "", "bk_alice")).status).toBe(200);
    const r = await call("GET", "", "bk_alice");
    expect(r.status).toBe(429);
    expect(((await r.json()) as any).error.code).toBe("RATE_LIMITED");
    expect((await call("GET", "", "bk_bob")).status).toBe(200); // separate bucket
    const ip = { "x-forwarded-for": "1.2.3.4" };
    expect((await call("GET", "", undefined, undefined, ip)).status).toBe(200);
    expect((await call("GET", "", undefined, undefined, ip)).status).toBe(200);
    expect((await call("GET", "", undefined, undefined, ip)).status).toBe(429);
    tick(30);
    expect((await call("GET", "", undefined, undefined, ip)).status).toBe(200);
  });
});
