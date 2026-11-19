import type { Metadata } from "next";
import { WEBHOOK_EVENTS } from "@blackout/api";

export const metadata: Metadata = { title: "Developers" };

const pre = "mt-3 overflow-x-auto rounded-md border border-line bg-ink-950 p-3 font-mono text-[11px] sm:p-4 sm:text-xs leading-relaxed text-fg-2";

const SDK = `import { Blackout } from "@blackout/sdk";

const bo = new Blackout({ baseUrl: "https://<host>/api/v1", apiKey: process.env.BLACKOUT_API_KEY });
const markets = await bo.markets.list();
const rfq = await bo.rfq.open({ /* … */ invitees: [maker] });   // encrypted to the makers
const tx = await bo.settlement.prepareFund(/* … */);   // unsigned; you sign and send
`;

const MCP = `{
  "mcpServers": {
    "blackout": {
      "command": "pnpm",
      "args": ["--filter", "@blackout/mcp", "start"],
      "env": {
        "BLACKOUT_API_URL": "https://<host>/api/v1",
        "BLACKOUT_RPC_URL": "https://rpc.testnet.chain.robinhood.com",
        "BLACKOUT_AGENT_KEY": "<session key, gas only>",
        "BLACKOUT_ACCOUNT": "<AgentAccount>",
        "BLACKOUT_POLICY": "./agent-policy.json"
      }
    }
  }
}`;

const VERIFY = `import { verifyWebhook } from "@blackout/sdk";

export async function POST(req: Request) {
  const body = await req.text();                       // raw body, before JSON.parse
  const ok = verifyWebhook({
    secret: process.env.BLACKOUT_WEBHOOK_SECRET!,
    id: req.headers.get("blackout-webhook-id")!,
    signature: req.headers.get("blackout-signature")!,  // t=<unix>,v1=<hmac-sha256 hex>
    body,
  });
  if (!ok) return new Response("bad signature", { status: 401 });
  const event = JSON.parse(body);                      // dedupe on event.id: retries reuse it
  return new Response(null, { status: 204 });
}`;

export default function Page() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Module M5</p>
      <h1 className="display mt-3 text-4xl sm:text-5xl">Developers</h1>
      <p className="mt-4 max-w-2xl text-fg-2">
        The REST API, TypeScript SDK and MCP server are the same primitives this app uses. The server never holds a key:
        writes come back as EIP-712 payloads or unsigned transactions for you (or your agent) to sign.
      </p>

      <section className="mt-12">
        <p className="label">REST · /api/v1</p>
        <ul className="mt-3 space-y-1 font-mono text-xs text-fg-2">
          <li>Reads are open. With API keys configured, every write needs x-api-key.</li>
          <li>Rate limit: 120 req/min per key, 30 per IP without one. 429 RATE_LIMITED, x-ratelimit-remaining on success.</li>
          <li>Idempotency-Key on writes: same key + same body replays the first answer; different body is 422.</li>
          <li>Full reference: docs/API_SPEC.md.</li>
        </ul>
      </section>

      <section className="mt-10">
        <p className="label">SDK · @blackout/sdk</p>
        <pre className={pre}>{SDK}</pre>
      </section>

      <section className="mt-10">
        <p className="label">MCP · @blackout/mcp</p>
        <p className="mt-3 max-w-2xl text-sm text-fg-2">
          Every write tool runs schema, your signed policy, a simulation and a risk summary before acting, and supports
          dryRun and idempotencyKey. Funds move only through AgentAccount.executeAsSession. Create the policy in the Agent
          Control Center.
        </p>
        <pre className={pre}>{MCP}</pre>
      </section>

      <section className="mt-10">
        <p className="label">Webhooks</p>
        <p className="mt-3 max-w-2xl text-sm text-fg-2">
          POST /api/v1/webhooks {"{ url, events }"} with your API key returns a signing secret once. Deliveries carry ids
          and statuses only, never sizes, prices or terms. Failed deliveries retry after 10 s, 1 min, 5 min and 30 min
          with the same event id.
        </p>
        <p className="mt-3 font-mono text-xs text-fg-3">{WEBHOOK_EVENTS.join(" · ")}</p>
        <pre className={pre}>{VERIFY}</pre>
      </section>
    </main>
  );
}
