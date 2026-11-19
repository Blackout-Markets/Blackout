#!/usr/bin/env tsx
/**
 * stdio entry for MCP clients (Claude Desktop, Cursor, ...). Config by env, never by tool input:
 *   BLACKOUT_API_URL      REST v1 base, e.g. https://blackout.example/api/v1
 *   BLACKOUT_RPC_URL      chain RPC
 *   BLACKOUT_AGENT_KEY    agent session key (0x...): signs coordination + sends executeAsSession; holds gas only
 *   BLACKOUT_ACCOUNT      AgentAccount address that holds funds
 *   BLACKOUT_POLICY       path to {"policy": AgentPolicy, "signature": owner EIP-712 sig}
 *   BLACKOUT_USD_TOKEN    settlement asset (USDG) address; BLACKOUT_USD_DECIMALS (default 6)
 */
import { readFileSync } from "node:fs";
import { deriveCoordinationKey } from "@blackout/private-rfq";
import { AgentPolicy } from "@blackout/schemas";
import { Blackout } from "@blackout/sdk";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPublicClient, createWalletClient, getAddress, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createBlackoutMcp } from "./server";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const transport = http(need("BLACKOUT_RPC_URL"));
const probe = createPublicClient({ transport });
const id = await probe.getChainId();
const chain = { id, name: `chain-${id}`, nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [need("BLACKOUT_RPC_URL")] } } };
const publicClient = createPublicClient({ chain, transport });
const agent = privateKeyToAccount(need("BLACKOUT_AGENT_KEY") as Hex);
const agentWallet = createWalletClient({ account: agent, chain, transport });
const file = JSON.parse(readFileSync(need("BLACKOUT_POLICY"), "utf8"));
const signer = { address: agent.address, signTypedData: (x: unknown) => agent.signTypedData(x as never) };
const coordinationKey = await deriveCoordinationKey(signer, id);
const sdk = new Blackout({ baseUrl: need("BLACKOUT_API_URL"), chainId: id, signer, coordinationKey, publicClient: publicClient as never });
await sdk.keys.register().catch(() => undefined);
const server = createBlackoutMcp({
  sdk,
  agent,
  agentWallet,
  publicClient: publicClient as never,
  coordinationKey,
  account: getAddress(need("BLACKOUT_ACCOUNT")),
  policy: AgentPolicy.parse(file.policy),
  policySignature: file.signature as Hex,
  usd: { address: getAddress(need("BLACKOUT_USD_TOKEN")), decimals: Number(process.env.BLACKOUT_USD_DECIMALS ?? 6) },
});
await server.connect(new StdioServerTransport());
