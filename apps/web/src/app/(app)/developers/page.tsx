import type { Metadata } from "next";
import Link from "next/link";
import { WEBHOOK_EVENTS, zkpassStatus } from "@blackout/api";
import { explorerAddressUrl } from "@blackout/chains";
import { readJson } from "@/lib/server/receipts";
import { zkpassConfig } from "@/lib/server/api";
import {
  AUTH_LABEL,
  ERRORS,
  MCP_TOOLS,
  ROUTE_GROUPS,
  SDK_GROUPS,
  STEPS,
} from "./content";

export const metadata: Metadata = { title: "Developers" };
export const dynamic = "force-dynamic";

const CHAIN = 46630;
const NETS = [
  [4663, "Mainnet 4663"],
  [46630, "Testnet 46630"],
] as const;
const pre =
  "mt-3 overflow-x-auto rounded-md border border-line bg-ink-950 p-3 font-mono text-[11px] sm:p-4 sm:text-xs leading-relaxed text-fg-2";
const td = "border-t border-line px-3 py-2 align-top";

const TOC = [
  ["overview", "Overview"],
  ["flow", "How a trade works"],
  ["quickstart", "Quickstart"],
  ["rest", "REST API"],
  ["errors", "Errors"],
  ["sdk", "SDK"],
  ["proofs", "Proofs & receipts"],
  ["zkpass", "zkPass integration"],
  ["mcp", "Agents & MCP"],
  ["webhooks", "Webhooks"],
  ["contracts", "Contracts"],
  ["security", "Security status"],
] as const;

const CURL = `HOST=https://blackoutweb-production.up.railway.app

# open endpoints, no key needed
curl "$HOST/api/v1/markets?chainId=46630"
curl "$HOST/api/v1/settlements/0x<id>?chainId=46630"
curl "$HOST/api/v1/receipts/0x<id>?chainId=46630"

# errors always look like
# {"error":{"code":"UNSUPPORTED_CHAIN","message":"..."}}`;

const SDK = `import { Blackout } from "@blackout/sdk";
import { deriveCoordinationKey } from "@blackout/private-rfq";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.PRIVATE_KEY as \`0x\${string}\`);
const bo = new Blackout({
  baseUrl: "https://blackoutweb-production.up.railway.app", // origin only, the SDK adds /api/v1
  chainId: 46630,
  signer: account,                                              // signs EIP-712 coordination requests
  coordinationKey: await deriveCoordinationKey(account, 46630), // X25519 key derived from one signature
  walletClient: createWalletClient({ account, transport: http(RPC) }),
  publicClient: createPublicClient({ transport: http(RPC) }),
});

await bo.keys.register();                                       // once per wallet

const { rfqId } = await bo.rfq.open({
  market: TOKEN, side: "BUY", size: 10n * 10n ** 18n,
  limitPayAmount: 2_000n * 10n ** 6n, settlementAsset: USDG,
  ttlSeconds: 600, invitees: [MAKER],                           // encrypted to MAKER's published key
});

const [best] = await bo.rfq.getQuotes(rfqId);                   // decrypted locally
await bo.rfq.accept(rfqId, best);

const tx = await bo.settlement.prepareFund(settlementId, best.body.terms); // unsigned + approval
await bo.settlement.execute(tx, { confirm: true });                       // simulate, then send`;

const PROOF = `import { checkProof, proofTypeId } from "@blackout/proofs";

const r = await checkProof(
  publicClient,
  "0xC5fE186197661b175F60b366DF0cfBDda976fB65", // ProofRegistry on mainnet 4663 (testnet 46630: 0xAff2…43Dc)
  proofTypeId("FUNDING"),                       // keccak256("blackout.proof.funding.v2")
  [publicInput0, publicInput1],                 // bytes32[] public inputs
);

// Same order as ProofRegistry.isValid:
// r.status: "NOT_RECORDED" | "REVOKED" | "EXPIRED" | "TYPE_INACTIVE" | "VALID"
// r.valid is true exactly when the registry says the proof is valid`;

const MCP = `{
  "mcpServers": {
    "blackout": {
      "command": "pnpm",
      "args": ["--filter", "@blackout/mcp", "start"],
      "env": {
        "BLACKOUT_API_URL": "https://blackoutweb-production.up.railway.app/api/v1",
        "BLACKOUT_RPC_URL": "https://rpc.testnet.chain.robinhood.com",
        "BLACKOUT_AGENT_KEY": "<session key, holds gas only>",
        "BLACKOUT_ACCOUNT": "<your AgentAccount>",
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

const CONTRACT_ROLE: Record<string, string> = {
  BilateralEscrow:
    "Two-sided atomic swap: both deposit and it settles in one tx, or each refunds after the deadline.",
  SettlementFactory: "Deploys settlement instances.",
  SettlementRegistry: "Records which ids settled (receipts read it).",
  AgreementEngine: "Multi-condition agreements (not exposed to agents in v1).",
  TimeCondition: "Condition: after a timestamp.",
  DeadlineCondition: "Condition: before a timestamp.",
  SettlementCondition: "Condition: another settlement closed.",
  AttestationCondition: "Condition: an attester signed off.",
  CompositeCondition: "AND / OR of other conditions.",
  ShieldedVault:
    "Shielded pool: deposit, private transfer, withdraw with a ZK proof. Per-asset deposit cap.",
  HonkVerifier: "Generated UltraHonk verifier for the transact circuit.",
  ProofRegistry:
    "Stores proof records; isValid checks recorded / revoked / expired / type active.",
  ProofCondition:
    "Condition: a valid proof of a given type exists for this settlement.",
  FundingVerifier: "Verifier for FUNDING proofs.",
  EligibilityVerifier: "Verifier for ELIGIBILITY proofs.",
  AuthorizationVerifier: "Verifier for AGENT_AUTHORIZATION proofs.",
  PriceLimitVerifier: "Verifier for PRICE_LIMIT proofs.",
  FundingCondition: "Condition: FUNDING proof present.",
  PriceLimitCondition: "Condition: PRICE_LIMIT proof present.",
  owner: "Owner recorded at deploy time.",
  testToken: "Test ERC-20 used for vault demos.",
  guardian: "Guardian Safe (multisig) that proposes timelock actions.",
  TimelockController: "Admin actions wait 24 h before they apply.",
  AdminGate:
    "Owner of the protocol contracts; driven only through the timelock.",
};

type Row = { name: string; address: string };

async function contracts(
  CHAIN: number,
): Promise<{ group: string; rows: Row[] }[]> {
  const files: [string, string][] = [
    ["Settlement", `chain-${CHAIN}.json`],
    ["Shielded vault & proofs", `shielded-chain-${CHAIN}.json`],
    ["Governance", `governance-chain-${CHAIN}.json`],
  ];
  const out: { group: string; rows: Row[] }[] = [];
  for (const [group, file] of files) {
    const j = await readJson(file);
    if (!j) continue;
    const rows: Row[] = [];
    for (const [name, v] of Object.entries(j)) {
      if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v))
        rows.push({ name, address: v });
    }
    if (rows.length) out.push({ group, rows });
  }
  return out;
}

function H2({
  id,
  label,
  title,
  children,
}: {
  id: string;
  label: string;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div id={id} className="scroll-mt-24">
      <p className="label">{label}</p>
      <h2 className="display mt-2 text-2xl sm:text-3xl">{title}</h2>
      {children ? (
        <div className="mt-3 max-w-3xl space-y-2 text-sm text-fg-2">
          {children}
        </div>
      ) : null}
    </div>
  );
}

const Code = ({ children }: { children: React.ReactNode }) => (
  <code className="font-mono text-[12px] text-fg">{children}</code>
);

export default async function Page() {
  const nets = await Promise.all(
    NETS.map(async ([id, label]) => ({
      id,
      label,
      groups: await contracts(id),
    })),
  );
  const zk = await Promise.all(
    NETS.map(async ([id, label]) => ({ id, label, status: await zkpassStatus(zkpassConfig, id) })),
  );
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Developers · Robinhood Chain mainnet 4663 · testnet {CHAIN}</p>
      <h1 className="display mt-3 text-4xl sm:text-5xl">Build on BLACKOUT</h1>
      <p className="mt-4 max-w-2xl text-fg-2">
        Private RFQ, atomic escrow settlement, a shielded vault and on-chain
        proofs, exposed as a REST API, a TypeScript SDK and an MCP server for
        agents. These are the same primitives this app runs on.
      </p>

      <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-fg-3">
        <span>For agents:</span>
        <a className="text-fg-2 hover:text-fg" href="/llms.txt">
          llms.txt
        </a>
        <a className="text-fg-2 hover:text-fg" href="/openapi.json">
          openapi.json
        </a>
        <a
          className="text-fg-2 hover:text-fg"
          href="/.well-known/agent-card.json"
        >
          agent-card.json
        </a>
      </p>

      <nav
        className="mt-8 flex flex-wrap gap-2 text-xs"
        aria-label="On this page"
      >
        {TOC.map(([id, t]) => (
          <a
            key={id}
            href={`#${id}`}
            className="rounded-full border border-line px-3 py-1 text-fg-2 hover:text-fg"
          >
            {t}
          </a>
        ))}
      </nav>

      <section className="mt-14">
        <H2 id="overview" label="01" title="Overview">
          <p>
            <strong className="text-fg">
              The server never holds your key.
            </strong>{" "}
            Every write comes back either as an EIP-712 message you sign, or as
            an unsigned transaction you send from your own wallet.
          </p>
          <p>
            <strong className="text-fg">Trade terms stay private.</strong> Size,
            limit price and quotes travel as X25519 + XChaCha20 ciphertext
            addressed to the parties. The relay, webhooks and receipts carry
            ids, hashes and statuses only.
          </p>
          <p>
            <strong className="text-fg">Settlement is atomic.</strong> Both
            sides deposit into BilateralEscrow and it swaps in one transaction,
            or each side takes its deposit back after the deadline.
          </p>
        </H2>
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          {[
            ["REST", "/api/v1", "Plain HTTP + JSON. Works from any language."],
            [
              "SDK",
              "@blackout/sdk",
              "TypeScript. Handles signing, encryption and simulation for you.",
            ],
            [
              "MCP",
              "@blackout/mcp",
              "Tools for AI agents, bounded by a signed policy.",
            ],
          ].map(([t, s, d]) => (
            <div key={t} className="rounded-md border border-line p-4">
              <p className="label">{t}</p>
              <p className="mt-2 font-mono text-xs text-fg">{s}</p>
              <p className="mt-2 text-sm text-fg-2">{d}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-16">
        <H2 id="flow" label="02" title="How a trade works" />
        <ol className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {STEPS.map((s) => (
            <li key={s.n} className="rounded-md border border-line p-4">
              <p className="font-mono text-xs text-fg-3">STEP {s.n}</p>
              <p className="mt-1 text-fg">{s.title}</p>
              <p className="mt-2 text-sm text-fg-2">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-16">
        <H2 id="quickstart" label="03" title="Quickstart">
          <p>
            Base URL{" "}
            <Code>https://blackoutweb-production.up.railway.app/api/v1</Code>.
            Pass <Code>?chainId=4663</Code> (mainnet) or{" "}
            <Code>?chainId=46630</Code> (testnet); other ids return{" "}
            <Code>UNSUPPORTED_CHAIN</Code>.
          </p>
          <p>
            The Stock Token list mirrors the mainnet (4663) registry, so{" "}
            <Code>/markets</Code> on 46630 returns <Code>[]</Code> until testnet
            tokens are listed. Testnet trades use token addresses directly.
          </p>
        </H2>
        <pre className={pre}>{CURL}</pre>
        <ul className="mt-4 max-w-3xl list-disc space-y-1 pl-5 text-sm text-fg-2">
          <li>
            Reads are open. When API keys are configured, every write also needs{" "}
            <Code>x-api-key</Code>.
          </li>
          <li>
            Rate limit: 120 req/min per key, 30 per IP without one. Over the
            limit returns 429; successful responses carry{" "}
            <Code>x-ratelimit-remaining</Code>.
          </li>
          <li>
            Send <Code>Idempotency-Key</Code> on writes. Same key + same body
            replays the first answer; same key with a different body is 422.
          </li>
          <li>Request bodies are capped at 256 KiB.</li>
        </ul>
      </section>

      <section className="mt-16">
        <H2 id="rest" label="04" title="REST API">
          <p>
            Auth column: <Code>open</Code> needs nothing;{" "}
            <Code>EIP-712 body</Code> means the body is a typed message signed
            by your wallet; <Code>signed read</Code> means you sign to prove you
            are a party; <Code>x-api-key</Code> needs an API key. Paths are
            relative to <Code>/api/v1</Code>.
          </p>
        </H2>
        {ROUTE_GROUPS.map((g) => (
          <div key={g.title} className="mt-8">
            <p className="text-fg">{g.title}</p>
            <p className="mt-1 text-sm text-fg-3">{g.blurb}</p>
            <div className="mt-3 overflow-x-auto rounded-md border border-line">
              <table className="w-full min-w-[640px] text-left text-sm">
                <tbody>
                  {g.routes.map((r) => (
                    <tr key={r.method + r.path}>
                      <td className={`${td} w-16 font-mono text-xs text-fg`}>
                        {r.method}
                      </td>
                      <td className={`${td} font-mono text-xs text-fg`}>
                        {r.path}
                      </td>
                      <td
                        className={`${td} w-28 font-mono text-[11px] text-fg-3`}
                      >
                        {AUTH_LABEL[r.auth]}
                      </td>
                      <td className={`${td} text-fg-2`}>
                        {r.what}
                        {r.notes ? (
                          <span className="block text-xs text-fg-3">
                            {r.notes}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
        <p className="mt-4 text-sm text-fg-3">
          Full request and response shapes: docs/API_SPEC.md in the repository.
        </p>
      </section>

      <section className="mt-16">
        <H2 id="errors" label="05" title="Errors">
          <p>
            Every error is <Code>{'{ "error": { "code", "message" } }'}</Code>.
            Branch on <Code>code</Code>, show <Code>message</Code>.
          </p>
        </H2>
        <div className="mt-4 overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[560px] text-left text-sm">
            <tbody>
              {ERRORS.map(([s, c, d]) => (
                <tr key={c}>
                  <td className={`${td} w-14 font-mono text-xs text-fg-3`}>
                    {s}
                  </td>
                  <td className={`${td} w-56 font-mono text-xs text-fg`}>
                    {c}
                  </td>
                  <td className={`${td} text-fg-2`}>{d}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-16">
        <H2 id="sdk" label="06" title="SDK · @blackout/sdk">
          <p>
            One client, grouped by area. Nothing moves money unless you call{" "}
            <Code>settlement.execute</Code> with <Code>confirm: true</Code>; it
            checks the wallet and chain and simulates first.
          </p>
        </H2>
        <pre className={pre}>{SDK}</pre>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {SDK_GROUPS.map((g) => (
            <div key={g.ns} className="rounded-md border border-line p-4">
              <p className="font-mono text-xs text-fg">bo.{g.ns}</p>
              <ul className="mt-3 space-y-2 text-sm">
                {g.methods.map((m) => (
                  <li key={m.call}>
                    <span className="font-mono text-[12px] text-fg">
                      {m.call}
                    </span>
                    <span className="block text-fg-2">{m.does}</span>
                    {m.needs ? (
                      <span className="block text-xs text-fg-3">
                        needs: {m.needs}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-16">
        <H2 id="proofs" label="07" title="Proofs & receipts · @blackout/proofs">
          <p>
            A settlement can be gated on proofs (funding, eligibility, price
            limit, agent authorization). ProofCondition lets it finalize only
            when ProofRegistry holds a valid record bound to that settlement.
          </p>
          <p>
            Proof type ids are{" "}
            <Code>
              keccak256(&quot;blackout.proof.&lt;name&gt;.v&lt;n&gt;&quot;)
            </Code>
            . See live status in the{" "}
            <Link href="/proofs" className="underline">
              Proof Center
            </Link>
            . Receipts (<Code>GET /receipts/:id</Code>) return 404 quickly for
            ids that have not settled.
          </p>
        </H2>
        <pre className={pre}>{PROOF}</pre>
      </section>

      <section className="mt-16">
        <H2 id="zkpass" label="08" title="BLACKOUT × zkPass">
          <p>
            Private external data can become an input to settlement and agent authority without exposing the
            underlying value. The integration is in code and tested, but not live: a module shows{" "}
            <Code>LIVE</Code> only when its verifier, registry or condition really exists on that chain, and TransGate
            shows <Code>CONNECTED</Code> only when a zkPass DevHub app id and schemas are configured.
          </p>
          <p>
            Full technical notes:{" "}
            <a href="https://github.com/Blackout-Markets/Blackout/blob/main/docs/ZKPASS_INTEGRATION.md" className="underline">
              docs/ZKPASS_INTEGRATION.md
            </a>
            . Check a result in the{" "}
            <Link href="/proofs" className="underline">
              Proof Center
            </Link>
            .
          </p>
        </H2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {zk.map((z) => (
            <div key={z.id} className="rounded-md border border-line p-4">
              <p className="flex items-baseline justify-between gap-2">
                <span className="text-fg">{z.label}</span>
                <span className="font-mono text-[11px] text-fg-3">
                  app id {z.status.appId ? "configured" : "not configured"} · {z.status.schemas} schema
                  {z.status.schemas === 1 ? "" : "s"}
                </span>
              </p>
              <dl className="mt-3 divide-y divide-line font-mono text-xs">
                {(
                  [
                    ["Proof-Gated Settlement", z.status.modules.proofGatedSettlement],
                    ["Proof-Gated Agent Authority", z.status.modules.proofGatedAgentAuthority],
                    ["TransGate", z.status.modules.transgate],
                    ["Robinhood Verifier", z.status.modules.onchainVerifier],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-3 py-1.5">
                    <dt className="text-fg-3">{k}</dt>
                    <dd className={v === "LIVE" || v === "CONNECTED" ? "text-celadon" : "text-fg-3"}>{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-fg-3">
          Raw private source data is never stored, logged, or sent to an LLM: only proof id, schema id, status,
          timestamp and the wallet the proof is bound to cross the boundary.
        </p>
      </section>

      <section className="mt-16">
        <H2 id="mcp" label="09" title="Agents & MCP · @blackout/mcp">
          <p>
            An agent trades through an AgentAccount using a session key that
            holds gas only. Every write tool runs schema validation, your signed
            policy, a simulation and a risk summary before acting, and accepts{" "}
            <Code>dryRun</Code> and <Code>idempotencyKey</Code>. Create the
            policy in the{" "}
            <Link href="/agents" className="underline">
              Agent Control Center
            </Link>
            .
          </p>
        </H2>
        <pre className={pre}>{MCP}</pre>
        <div className="mt-4 overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[520px] text-left text-sm">
            <tbody>
              {MCP_TOOLS.map((t) => (
                <tr key={t.name}>
                  <td className={`${td} font-mono text-xs text-fg`}>
                    {t.name}
                  </td>
                  <td className={`${td} w-16 font-mono text-[11px] text-fg-3`}>
                    {t.kind}
                  </td>
                  <td className={`${td} text-fg-2`}>{t.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-16">
        <H2 id="webhooks" label="10" title="Webhooks">
          <p>
            <Code>POST /api/v1/webhooks {"{ url, events }"}</Code> with your API
            key returns a signing secret once. Deliveries carry ids and statuses
            only, never sizes, prices or terms. Failed deliveries retry after 10
            s, 1 min, 5 min and 30 min with the same event id.
          </p>
        </H2>
        <div className="mt-4 flex flex-wrap gap-2">
          {WEBHOOK_EVENTS.map((e) => (
            <span
              key={e}
              className="rounded border border-line px-2 py-1 font-mono text-[11px] text-fg-2"
            >
              {e}
            </span>
          ))}
        </div>
        <pre className={pre}>{VERIFY}</pre>
      </section>

      <section className="mt-16">
        <H2
          id="contracts"
          label="11"
          title="Contracts on mainnet 4663 and testnet 46630"
        >
          <p>
            Read from the deployment files on each request, so this is the exact
            set the app uses.
          </p>
        </H2>
        {nets.map((n) =>
          n.groups.map((g) => (
            <div key={`${n.id}-${g.group}`} className="mt-6">
              <p className="text-fg">
                {n.label} · {g.group}
              </p>
              <div className="mt-3 overflow-x-auto rounded-md border border-line">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <tbody>
                    {g.rows.map((r) => {
                      const url = explorerAddressUrl(n.id, r.address);
                      return (
                        <tr key={r.name}>
                          <td className={`${td} w-48 text-fg`}>{r.name}</td>
                          <td className={`${td} font-mono text-[11px]`}>
                            {url ? (
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-fg-2 underline"
                              >
                                {r.address}
                              </a>
                            ) : (
                              r.address
                            )}
                          </td>
                          <td className={`${td} text-xs text-fg-3`}>
                            {CONTRACT_ROLE[r.name] ?? ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )),
        )}
      </section>

      <section className="mt-16">
        <H2 id="security" label="12" title="Security status">
          <p>
            Findings and fixes are tracked in docs/INTERNAL_AUDIT.md: mutation
            testing (751 of 766 mutants killed, the rest equivalent), Foundry
            fuzz and invariant suites, and Halmos symbolic checks of escrow
            conservation, nullifier single use and deposit caps.
          </p>
          <p>
            An independent external audit is still required. Until then deposits
            are capped per asset, and caps rise only through the timelock (48 h
            on mainnet, 24 h on testnet).
          </p>
        </H2>
      </section>
    </main>
  );
}
