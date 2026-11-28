# MCP server

`apps/mcp` exposes BLACKOUT to any Model Context Protocol client (Claude Desktop, Cursor, custom agents) over stdio.
The model chooses tools; it never chooses raw transactions, and the agent key never holds funds.

## Setup

1. Deploy or reuse an `AgentAccount` owned by your wallet and fund it with the settlement asset (USDG).
2. Build an agent policy and sign it with the owner key (web app: Agents page, or `@blackout/agent-policy`).
   Save it as `{"policy": <AgentPolicy>, "signature": "0x…"}`.
3. Grant the session on-chain (`AgentAccount.grantSession`, built by `toSessionGrant`).
4. Point your MCP client at the server:

```json
{
  "mcpServers": {
    "blackout": {
      "command": "pnpm",
      "args": ["--silent", "--filter", "@blackout/mcp", "start"],
      "env": {
        "BLACKOUT_API_URL": "https://blackoutmarkets.xyz",
        "BLACKOUT_RPC_URL": "https://robinhood.drpc.org",
        "BLACKOUT_AGENT_KEY": "0x<session key, gas only>",
        "BLACKOUT_ACCOUNT": "0x<AgentAccount>",
        "BLACKOUT_POLICY": "/abs/path/policy.json",
        "BLACKOUT_USD_TOKEN": "0x<USDG>"
      }
    }
  }
}
```

| Variable | Meaning |
| --- | --- |
| `BLACKOUT_API_URL` | Origin of the BLACKOUT app (the SDK appends `/api/v1`) |
| `BLACKOUT_RPC_URL` | Chain RPC; the chain id is read from it |
| `BLACKOUT_AGENT_KEY` | Agent session key. Signs coordination messages and sends `executeAsSession`; holds gas only |
| `BLACKOUT_ACCOUNT` | `AgentAccount` that holds the funds |
| `BLACKOUT_POLICY` | Path to the owner-signed policy file |
| `BLACKOUT_USD_TOKEN`, `BLACKOUT_USD_DECIMALS` | Settlement asset and its decimals (default 6) |

Configuration comes only from env, never from tool input. On start the server registers the agent's coordination key.

## Safety pipeline

Every write tool:

1. validates input against a schema, and the trade against the accepted RFQ (size, limit, settlement account);
2. runs the owner-signed policy through `@blackout/agent-policy` (first failing step is returned as the reason);
3. simulates and returns a plain-language risk summary;
4. only then signs: coordination messages with the agent key, money only via `AgentAccount.executeAsSession`.

`dryRun: true` stops after step 3. `idempotencyKey` replays the first result. On-chain session limits
(`perCall`, `daily`) still apply if a policy check were bypassed.

## Tools (20)

| Tool | Kind | Description |
| --- | --- | --- |
| `blackout_get_markets` | read | List Stock Token markets on the configured chain. |
| `blackout_get_market` | read | One market by token address (preferred) or symbol. |
| `blackout_list_rfqs` | read | RFQs this agent made or was invited to (public state only; no sizes or prices). |
| `blackout_get_rfq_status` | read | Status of one RFQ, with the plaintext size/limit if this agent created it or was invited. |
| `blackout_get_quotes` | read | Decrypt quotes on an RFQ this agent created and check each against the request (size, limit, settlement account). |
| `blackout_get_receipt` | read | Public settlement receipt (no size or price). |
| `blackout_get_agent_policy` | read | The owner-signed policy this agent runs under, the on-chain session it maps to, and today's remaining limits. |
| `blackout_simulate_action` | read | Dry-run the policy engine for an action without doing it. |
| `blackout_create_rfq` | write | Open a private RFQ to invited counterparties. Size and limit are encrypted; terms will settle from the AgentAccount. |
| `blackout_submit_quote` | write | Quote on an RFQ this agent was invited to. v1: dryRun only (policy check + risk); live quoting from an AgentAccount comes later. |
| `blackout_accept_quote` | write | Accept a quote on this agent's RFQ after deterministic checks (size, limit, settlement account) and policy. |
| `blackout_counter_quote` | write | Counter one quote on this agent's RFQ with a total price for the full size. Encrypted to the quoter; the relay never sees the price. Nothing is binding until the quoter revises and the agent accepts. |
| `blackout_get_counters` | read | Decrypt counter prices the maker sent on quotes from this agent. |
| `blackout_revise_quote` | write | Replace one of this agent's quotes with a new total price (e.g. to meet a counter). v1: dryRun only, like submit_quote. |
| `blackout_agreement_templates` | read | List programmable-agreement templates (arbiter escrow, milestone, panel, time lock, ...). |
| `blackout_create_agreement` | write | Lock funds from the AgentAccount in an AgreementEngine agreement built from a template. Released to the payee when the conditions hold; refundable to the AgentAccount after the deadline. |
| `blackout_get_agreement` | read | Live state of an agreement this agent created: each condition met or not, and whether it can be finalized or refunded now. |
| `blackout_refund_agreement` | write | After the deadline, return an agreement's locked funds to the AgentAccount. Anyone may send it; this sends from the agent's session. |
| `blackout_fund_settlement` | write | Fund this agent's side of an accepted RFQ's escrow from the AgentAccount (approve + fund via session). |
| `blackout_refund` | write | After the deadline, return deposits of an accepted RFQ's escrow. |

`submit_quote` and `revise_quote` are dry-run only in v1. Tools planned but not offered in v1
(`generate_*_proof`, `verify_proof`, `finalize_settlement`) answer `NOT_IN_V1` with a reason instead of being absent.

## Local demo

```bash
anvil --code-size-limit 200000 --gas-limit 300000000 &
(cd contracts && forge script script/DeployT1.s.sol --rpc-url http://127.0.0.1:8545 --private-key $K --broadcast)
DEMO_PRIVATE_KEY=$K pnpm --filter @blackout/mcp demo
```
