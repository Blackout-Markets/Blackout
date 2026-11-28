# Webhooks

Subscribe a public https endpoint to BLACKOUT events. Deliveries are signed with HMAC-SHA256 and carry ids,
statuses and tx hashes only, never terms, sizes or prices. Routes and limits are also in
[API_SPEC.md](API_SPEC.md#webhooks-m5d).

## Subscribe

Webhooks need an API key (`x-api-key`; the deployment sets keys in `BLACKOUT_API_KEYS`).

```ts
import { Blackout, verifyWebhook } from "@blackout/sdk";

const bk = new Blackout({ baseUrl: "https://blackoutmarkets.xyz", chainId: 4663, apiKey: process.env.BLACKOUT_API_KEY });
const sub = await bk.webhooks.create("https://example.com/hooks/blackout", ["quote.received", "settlement.finalized"]);
// sub.secret is returned only once. Store it.
await bk.webhooks.test(sub.id);
```

| Method | Path | |
| --- | --- | --- |
| POST | `/api/v1/webhooks` | `{ url, events[] }` -> subscription including `secret` |
| GET | `/api/v1/webhooks` | your subscriptions, without secrets |
| DELETE | `/api/v1/webhooks/:id` | remove |
| GET | `/api/v1/webhooks/:id/deliveries` | last 100 deliveries: status, attempts, lastError |
| POST | `/api/v1/webhooks/:id/test` | send a `webhook.test` event now |

At most 10 subscriptions per key. Production accepts only https on public hosts and does not follow redirects.

## Events (21)

| Group | Events | Source |
| --- | --- | --- |
| RFQ | `intent.created`, `intent.expired`, `quote.received`, `quote.countered`, `quote.accepted` | relay writes |
| Proofs | `proof.required`, `proof.verified` | reserved |
| Settlement | `settlement.funded`, `settlement.ready`, `settlement.finalized`, `settlement.refunded` | escrow log watcher (`ready` reserved) |
| Agents | `policy.denied`, `session.granted`, `session.revoked`, `session.executed` | policy simulate, AgentAccount watcher |
| Shielded | `shielded.commitment`, `shielded.nullifier` | ShieldedVault watcher |
| Governance | `governance.scheduled`, `governance.executed`, `governance.cancelled` | TimelockController watcher |
| Test | `webhook.test` | `POST /webhooks/:id/test` |

`intent.expired`, `proof.required`, `proof.verified` and `settlement.ready` are accepted in subscriptions and
reserved for upcoming emitters. AgentAccounts are watched only when listed in `BLACKOUT_WATCH_ACCOUNTS`.

## Delivery

```http
POST /hooks/blackout
content-type: application/json
blackout-webhook-id: 0x…            # stable across retries; dedupe on it
blackout-signature: t=<unix>,v1=<hex>

{ "id": "0x…", "type": "settlement.finalized", "createdAt": 1764316800, "chainId": 4663, "data": { … } }
```

`v1 = HMAC-SHA256(secret, id + "." + t + "." + rawBody)`.

Non-2xx or a timeout (5 s) is retried after 10 s, 1 min, 5 min and 30 min, then marked `failed`.

## Verify

```ts
app.post("/hooks/blackout", express.text({ type: "*/*" }), (req, res) => {
  const ok = verifyWebhook({
    secret: process.env.BLACKOUT_WEBHOOK_SECRET!,
    id: req.header("blackout-webhook-id")!,
    body: req.body,                                  // the raw string, not re-serialized JSON
    signature: req.header("blackout-signature")!,
  });
  if (!ok) return res.status(401).end();
  const event = JSON.parse(req.body);
  // handle event.type
  res.status(200).end();
});
```

`verifyWebhook` rejects timestamps more than 5 minutes off (`toleranceSec`, default 300) and compares in constant time.

## Limits

Subscriptions, queue and dedupe set live in server memory: a restart clears them. Re-create subscriptions after a
redeploy and treat `blackout-webhook-id` as the idempotency key on your side.
