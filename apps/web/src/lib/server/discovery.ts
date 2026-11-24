import { robinhoodTestnet } from "@blackout/chains";
import { MCP_TOOLS, ROUTE_GROUPS, type Auth, type Route } from "@/app/(app)/developers/content";
import { readJson } from "@/lib/server/receipts";

/** Machine-readable discovery files (llms.txt, OpenAPI, A2A agent card), generated from the same route table as /developers. */

export const CHAIN = robinhoodTestnet.id;

/** Public origin behind Railway/Cloudflare (req.url is the internal host there). */
export function originOf(req: Request): string {
  const h = req.headers;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return new URL(req.url).origin;
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host.split(",")[0]!.trim()}`;
}

export async function deployed(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of [`chain-${CHAIN}.json`, `shielded-chain-${CHAIN}.json`, `governance-chain-${CHAIN}.json`]) {
    const j = await readJson(f);
    for (const [k, v] of Object.entries(j ?? {})) if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) out[k] = v;
  }
  return out;
}

const AUTH_TEXT: Record<Auth, string> = {
  none: "open",
  eip712: "EIP-712 signed body",
  "signed-read": "signed read (authorization: Blackout <base64 ReadRequest>)",
  "api-key": "x-api-key",
  body: "body { from, terms }",
  unsigned: "JSON body, returns unsigned transaction(s)",
};

const routes = (): Route[] => ROUTE_GROUPS.flatMap((g) => g.routes);

export async function llmsTxt(origin: string): Promise<string> {
  const c = await deployed();
  const api = `${origin}/api/v1`;
  const lines = [
    "# BLACKOUT",
    "",
    "> Private, proof-native settlement for tokenized stocks on Robinhood Chain. Encrypted RFQs, atomic bilateral escrow,",
    "> a zero-knowledge shielded vault, proof-gated conditions and policy-bound agent accounts. Non-custodial: the server",
    "> never holds a key and never sends a transaction. Status: testnet (chain id 46630), internally reviewed, NOT independently audited.",
    "",
    "## Endpoints",
    `Base URL: ${api}  (add ?chainId=46630; it is also the default)`,
    `OpenAPI: ${origin}/openapi.json`,
    `Agent card (A2A): ${origin}/.well-known/agent-card.json`,
    `Human docs: ${origin}/developers`,
    `Health: ${origin}/api/health`,
    "",
    "## Rules",
    "- Errors: {\"error\":{\"code\",\"message\"}} with the HTTP status. 501 NOT_IN_V1 for reserved routes.",
    "- Writes are EIP-712 signed coordination requests or return an UNSIGNED transaction (PreparedTx) that you sign and send.",
    "- Idempotency-Key header on any POST: same key + same body replays the first response; another body -> 422 IDEMPOTENCY_CONFLICT.",
    "- Rate limit: 120 req/min per x-api-key, 30 per IP without one (429 RATE_LIMITED).",
    "- RFQ size, limit and quotes travel only as ciphertext (X25519 + XChaCha20). The relay sees who talks to whom, not what.",
    "",
    "## Routes",
    ...routes().map((r) => `- ${r.method} ${r.path} [${AUTH_TEXT[r.auth]}] ${r.what}${r.notes ? ` ${r.notes}` : ""}`),
    "",
    "## Flow (taker buys a Stock Token block)",
    "1. Both parties POST /keys once (coordination public key).",
    "2. Taker POST /rfqs, encrypted to invited makers.",
    "3. Makers POST /rfqs/:id/quotes; taker decrypts locally and POST /quotes/:id/accept.",
    "4. Each side POST /settlements/:id/fund -> unsigned tx (+ approval). Send it from your own wallet.",
    "   Gasless: POST /settlements/:id/gasless -> sign Fund (+ Permit) off-chain; any relayer sends POST /settlements/:id/fund-for (escrows with fundFor only).",
    "5. The second deposit swaps both sides atomically in BilateralEscrow. After the deadline either side can refund.",
    "6. GET /receipts/:id: public receipt without size or price.",
    "",
    "## SDK and MCP",
    "- SDK (TypeScript, viem): @blackout/sdk  new Blackout({ baseUrl: origin, chainId: 46630, signer, coordinationKey, walletClient, publicClient })",
    "- MCP server (stdio): @blackout/mcp. Funds move only through AgentAccount.executeAsSession; the agent key holds gas only.",
    `  Tools: ${MCP_TOOLS.map((t) => t.name).join(", ")}`,
    "",
    "## Shielded vault",
    "- Deposit / private transfer / withdraw with an UltraHonk proof built client-side; keys derive from one EIP-712 signature.",
    `- Web: ${origin}/vault (connect a wallet). Read API: ${origin}/api/shielded?chainId=46630[&owner=0x..]`,
    "",
    `## Contracts (chain ${CHAIN})`,
    ...Object.entries(c).map(([k, v]) => `- ${k}: ${v}`),
    "",
    "## Security",
    "- Internally reviewed (docs/INTERNAL_AUDIT.md), not independently audited. Testnet only. Report issues to blackouttt@proton.me.",
    "",
  ];
  return lines.join("\n");
}

const toOpenApiPath = (p: string) => p.split("?")[0]!.replace(/:([A-Za-z]+)/g, "{$1}");

export async function openApi(origin: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const g of ROUTE_GROUPS) {
    for (const r of g.routes) {
      const path = toOpenApiPath(r.path);
      const params = [...path.matchAll(/\{([A-Za-z]+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
      const query = r.path.includes("?") ? r.path.split("?")[1]!.split("&").map((q) => q.replace(/=.*/, "")).filter(Boolean) : [];
      const op: Record<string, unknown> = {
        tags: [g.title],
        summary: r.what,
        description: [r.notes, `Auth: ${AUTH_TEXT[r.auth]}.`].filter(Boolean).join(" "),
        parameters: [
          ...params,
          ...query.map((name) => ({ name, in: "query", required: name === "account", schema: { type: "string" } })),
          { $ref: "#/components/parameters/chainId" },
        ],
        responses: {
          "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } },
          default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      };
      if (r.method !== "GET") {
        op.requestBody = { required: r.method === "POST", content: { "application/json": { schema: { type: "object" } } } };
        op.parameters = [...(op.parameters as unknown[]), { $ref: "#/components/parameters/idempotencyKey" }];
      }
      if (r.auth === "api-key") op.security = [{ apiKey: [] }];
      (paths[path] ??= {})[r.method.toLowerCase()] = op;
    }
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "BLACKOUT API",
      version: "1",
      description:
        "Private, proof-native settlement on Robinhood Chain. Non-custodial: writes are EIP-712 signed requests or return unsigned transactions. Testnet 46630, internally reviewed, not independently audited.",
    },
    servers: [{ url: `${origin}/api/v1` }],
    paths,
    components: {
      parameters: {
        chainId: { name: "chainId", in: "query", required: false, schema: { type: "integer", default: CHAIN } },
        idempotencyKey: { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string" } },
      },
      securitySchemes: { apiKey: { type: "apiKey", in: "header", name: "x-api-key" } },
      schemas: {
        Error: {
          type: "object",
          required: ["error"],
          properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } } },
        },
      },
    },
  };
}

export async function agentCard(origin: string) {
  return {
    name: "BLACKOUT",
    description: "Private settlement for tokenized stocks on Robinhood Chain: encrypted RFQs, atomic escrow, shielded vault, proof receipts.",
    url: `${origin}/api/v1`,
    documentationUrl: `${origin}/developers`,
    version: "1",
    provider: { organization: "BLACKOUT", url: origin },
    capabilities: { streaming: false, pushNotifications: true },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    links: { llms: `${origin}/llms.txt`, openapi: `${origin}/openapi.json`, health: `${origin}/api/health` },
    chains: [{ chainId: CHAIN, name: "Robinhood Chain Testnet", contracts: await deployed() }],
    skills: MCP_TOOLS.map((t) => ({ id: t.name, name: t.name, description: t.does, tags: [t.kind] })),
    security: "Internally reviewed, not independently audited. Testnet only.",
  };
}
