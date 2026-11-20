# BLACKOUT

Private, proof-native settlement for autonomous markets, on Robinhood Chain.
Source of truth: design notes. Architecture: docs/ARCHITECTURE.md.

## Status

Milestone progress lives in git history and docs/. Monitoring is `GET /api/health` and `GET /api/governance`.
Privacy labels in the UI come from that same table, so the app never claims more than is built.

## Layout

    apps/web              Next.js 16 app (port 3100)
    packages/schemas      zod schemas for brief §8, §10, §11, §21
    packages/chains       Robinhood Chain 46630 / 4663 + Anvil (viem), public RPCs only
    packages/market-data  canonical Stock Token registry (address-keyed, never ticker-only)
    contracts/            Foundry (solc 0.8.30, OpenZeppelin v5.7.0, forge-std v1.17.0 as submodules)

## Run

    git submodule update --init --recursive
    pnpm install
    pnpm dev                 # http://localhost:3100
    pnpm check               # typecheck + lint + test + forge test

## Secrets

- `.env*` and `.secrets/` are gitignored. RPC URLs that carry an API key go in env, never in source.
- Testnet deploy key: contracts/.env (see .env.example).
- Mainnet deploys require an audit, a Safe admin, and `I_UNDERSTAND_MAINNET=yes`, and are broadcast by the owner by hand.

## Network notes

Some ISP DNS resolvers filter `*.robinhood.com`. When that happens, `/api/health` reports
the testnet RPC check as failing. Fixes: use DNS 1.1.1.1 or browser secure DNS, or set `RPC_TESTNET`
(server-only; never put a keyed URL in `NEXT_PUBLIC_*`).
Mainnet falls back to the public endpoint `robinhood.drpc.org`.

Log queries (receipts, webhook watchers, governance queue) are split into windows of
`BLACKOUT_LOG_RANGE` blocks (default 10000; per chain `BLACKOUT_LOG_RANGE_46630`), and a window the
provider rejects as too wide is halved automatically. Alchemy's free tier caps `eth_getLogs` at 10
blocks: watchers keep up, but a receipt lookup only reaches about `BLACKOUT_LOG_MAX_REQUESTS` (300) x 10
recent blocks and then answers 422. For full receipt history use an RPC with a wide getLogs range. The
server client is a viem `fallback` (`RPC_TESTNET` first, then the public endpoint), so a request the keyed
RPC rejects is retried on the public one, which accepts the full range. Leave `BLACKOUT_LOG_RANGE` unset
unless every configured RPC is capped.

## Testnet (46630)

Contracts: `contracts/deployments/{chain,shielded-chain,governance-chain}-46630.json`. Listed assets are the
five sample stock tokens from the official faucet (https://faucet.testnet.chain.robinhood.com, 5 of each
per claim every 24 h): TSLA, AMZN, PLTR, NFLX, AMD, all 18 decimals. Vault deposit cap is 1000 tokens per
transact. The three owned contracts belong to AdminGate; the guardian is a Safe 1.4.1
(`0xE09305576d70B823eA9EBb8873A3Af47D5bFAA4e`, 1-of-1) and loosening changes wait 1 day in the timelock.

Robinhood Chain is an Arbitrum Orbit chain: inside a forge script `block.number` is the L1 block. The
deploy scripts store the L2 number from ArbSys (`arbBlockNumber()`) as `deployBlock`, which is what log
queries need.
