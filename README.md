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
the testnet RPC check as failing. Fixes: use DNS 1.1.1.1 or browser secure DNS, or set `NEXT_PUBLIC_RPC_TESTNET`.
Mainnet falls back to the public endpoint `robinhood.drpc.org`.
