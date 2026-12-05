import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Blackout } from "@blackout/sdk";
import { randomCoordinationKey } from "@blackout/private-rfq";
import { AgentPolicy } from "@blackout/schemas";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { expect, it } from "vitest";
import { addressOf, initHash, randomShieldedKeys, ShieldedAgent, type ShieldedWallet } from "@blackout/shielded";
import { createBlackoutMcp, type McpContext } from "../src/server";

const agent = privateKeyToAccount(generatePrivateKey());
const connect = async (shielded?: McpContext["shielded"]) => {
  const server = createBlackoutMcp({
    shielded,
    sdk: new Blackout({ baseUrl: "http://x", chainId: 31337, fetch: async () => new Response("{}", { status: 500 }) }),
    agent,
    agentWallet: {} as never,
    publicClient: {} as never,
    coordinationKey: randomCoordinationKey(),
    account: agent.address,
    policy: AgentPolicy.parse({
      owner: agent.address, agentKey: agent.address, validAfter: 0, validUntil: 2 ** 40, allowedMarkets: [], allowedContracts: [],
      allowedActions: [], maxPerTradeUsd: "0", maxDailyUsd: "0", maxOpenIntents: 0, policyNonce: `0x${"0".repeat(64)}`,
    }),
    policySignature: "0x",
    usd: { address: agent.address, decimals: 6 },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const c = new Client({ name: "t", version: "0" });
  await c.connect(a);
  return c;
};

it("exposes the v1 tools; money movers are not read-only", async () => {
  const c = await connect();
  const tools = (await c.listTools()).tools;
  const names = tools.map((t) => t.name);
  for (const n of ["blackout_create_rfq", "blackout_accept_quote", "blackout_fund_settlement", "blackout_get_receipt", "blackout_simulate_action"]) expect(names).toContain(n);
  expect(tools.find((t) => t.name === "blackout_fund_settlement")?.annotations?.readOnlyHint).toBe(false);
  expect(tools.find((t) => t.name === "blackout_get_quotes")?.annotations?.readOnlyHint).toBe(true);
  expect(names.every((n) => !/sign|send_tx|raw|withdraw/i.test(n))).toBe(true);
  for (const n of ["blackout_list_proof_schemas", "blackout_verify_external_proof", "blackout_get_proof_requirement", "blackout_get_proof_receipt", "blackout_check_settlement_proofs", "blackout_request_proof_gated_session"])
    expect(tools.find((t) => t.name === n)?.annotations?.readOnlyHint).toBe(true);
});

it("not-in-v1 tools explain instead of acting", async () => {
  const r = (await (await connect()).callTool({ name: "blackout_finalize_settlement", arguments: {} })) as { isError?: boolean; structuredContent?: { error: string } };
  expect(r.isError).toBe(true);
  expect(r.structuredContent?.error).toBe("NOT_IN_V1");
});

it("rejects malformed input before anything runs", async () => {
  const r = (await (await connect()).callTool({ name: "blackout_create_rfq", arguments: { market: "NVDA", side: "BUY", size: "-1", limitPrice: "x", invitees: [] } })) as { isError?: boolean };
  expect(r.isError).toBe(true);
});

it("policy denial comes back as a structured error", async () => {
  const r = (await (await connect()).callTool({ name: "blackout_simulate_action", arguments: { action: "WITHDRAW" } })) as { structuredContent?: { allowed: boolean } };
  expect(r.structuredContent, JSON.stringify(r)).toMatchObject({ allowed: false });
});

it("shielded tools: pay out to the AgentAccount within caps, refuse strangers and over-cap, no keys of the owner", async () => {
  await initHash();
  const token = agent.address;
  const sa = new ShieldedAgent(randomShieldedKeys(), {
    asset: token, withdrawTo: [agent.address], owner: addressOf(randomShieldedKeys()), perCall: 40n, daily: 50n, validUntil: 2 ** 40,
  });
  let bal = 100n;
  const sent: unknown[] = [];
  const wallet = () => ({ balance: () => bal, select: () => [{ note: { asset: BigInt(token), amount: bal, owner: 0n, blinding: 1n }, leafIndex: 0 }] }) as unknown as ShieldedWallet;
  const c = await connect({ agent: sa, sync: async () => wallet(), send: async (p) => (sent.push(p), (bal += p.extAmount), `0x${"ab".repeat(32)}`) });
  type R = { isError?: boolean; structuredContent?: Record<string, unknown> };
  const move = (args: Record<string, unknown>) => c.callTool({ name: "blackout_shielded_move", arguments: args }) as Promise<R>;
  expect(((await c.callTool({ name: "blackout_shielded_balance", arguments: {} })) as R).structuredContent).toMatchObject({ balance: "100", daily: "50" });
  expect((await move({ kind: "to_account", amount: "30", dryRun: true })).structuredContent).toMatchObject({ dryRun: true });
  expect(sent).toHaveLength(0);
  expect((await move({ kind: "to_account", amount: "30" })).structuredContent).toMatchObject({ hash: expect.any(String) });
  expect((await move({ kind: "to_account", amount: "5", recipient: "0x000000000000000000000000000000000000dEaD" })).structuredContent).toMatchObject({ reason: "RecipientNotAllowed" });
  expect((await move({ kind: "to_account", amount: "25" })).structuredContent).toMatchObject({ reason: "OverDaily" });
  expect((await move({ kind: "return_to_owner", amount: "70" })).structuredContent).toMatchObject({ hash: expect.any(String) });
  expect(sent).toHaveLength(2);
});

it("shielded tools explain when no allowance is configured", async () => {
  const r = (await (await connect()).callTool({ name: "blackout_shielded_balance", arguments: {} })) as { structuredContent?: { error: string } };
  expect(r.structuredContent?.error).toBe("NOT_CONFIGURED");
});
