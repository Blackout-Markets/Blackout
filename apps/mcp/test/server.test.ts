import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Blackout } from "@blackout/sdk";
import { randomCoordinationKey } from "@blackout/private-rfq";
import { AgentPolicy } from "@blackout/schemas";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { expect, it } from "vitest";
import { createBlackoutMcp } from "../src/server";

const agent = privateKeyToAccount(generatePrivateKey());
const connect = async () => {
  const server = createBlackoutMcp({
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

it("exposes the brief tools; money movers are not read-only", async () => {
  const c = await connect();
  const tools = (await c.listTools()).tools;
  const names = tools.map((t) => t.name);
  for (const n of ["blackout_create_rfq", "blackout_accept_quote", "blackout_fund_settlement", "blackout_get_receipt", "blackout_simulate_action"]) expect(names).toContain(n);
  expect(tools.find((t) => t.name === "blackout_fund_settlement")?.annotations?.readOnlyHint).toBe(false);
  expect(tools.find((t) => t.name === "blackout_get_quotes")?.annotations?.readOnlyHint).toBe(true);
  expect(names.every((n) => !/sign|send_tx|raw|withdraw/i.test(n))).toBe(true);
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
