# Getting started

## Requirements

| Tool | Version |
| --- | --- |
| Node.js | 22 (`.nvmrc`) |
| pnpm | 9.15.9 (`packageManager` in `package.json`) |
| Foundry | latest `forge` / `anvil` |
| Noir + Barretenberg | nargo 1.0.0, bb 6.0.0 (only to rebuild circuits) |

## Install and run

```bash
git clone --recursive https://github.com/Blackout-Markets/Blackout && cd Blackout
pnpm install
pnpm dev                 # web app on http://localhost:3100
```

Already cloned without `--recursive`: `git submodule update --init --recursive` (OpenZeppelin, forge-std).

The app defaults to Robinhood Chain mainnet (4663). Testnet (46630) is selectable in the network switch.

## Test

```bash
pnpm check               # typecheck + lint + unit tests + forge test
pnpm contracts:test      # contracts only
pnpm contracts:slither   # static analysis
pnpm audit               # dependency advisories (prod)
```

Per package: `pnpm --filter @blackout/<name> test` (`sdk`, `api`, `private-rfq`, `shielded`, `proofs`, `circuits`,
`agent-policy`, `schemas`, `market-data`, `mcp`).

## Local chain

```bash
anvil --code-size-limit 200000 --gas-limit 300000000 &
cd contracts
forge script script/DeployT1.s.sol --rpc-url http://127.0.0.1:8545 --private-key $K --broadcast
forge script script/DeployShielded.s.sol --rpc-url http://127.0.0.1:8545 --private-key $K --broadcast
```

`$K` is an anvil dev key. Deployments are written to `contracts/deployments/*-31337.json`. Demos read `RPC_URL` (default `http://127.0.0.1:8545`); the shielded and circuits demos refuse mainnet.

Demos against that chain:

```bash
DEMO_PRIVATE_KEY=$K pnpm --filter @blackout/agent-policy demo   # policy -> session grant -> executeAsSession
DEMO_PRIVATE_KEY=$K pnpm --filter @blackout/mcp demo            # a scripted model drives the MCP server
DEMO_PRIVATE_KEY=$K pnpm --filter @blackout/shielded demo       # shielded deposit / transfer / withdraw
DEMO_PRIVATE_KEY=$K pnpm --filter @blackout/circuits demo       # prove + verify the proof circuits
```

## Environment

| Where | Variable | Purpose |
| --- | --- | --- |
| `contracts/.env` | `DEPLOYER_PRIVATE_KEY`, `RH_TESTNET_RPC_URL`, `RH_MAINNET_RPC_URL` | deploy scripts (see `.env.example`) |
| web server | `RPC_TESTNET`, `RPC_MAINNET` | server-only RPC overrides (never `NEXT_PUBLIC_*` for a keyed URL) |
| web server | `BLACKOUT_API_KEYS` | `name:key,…`; when set, every non-GET needs `x-api-key` |
| web server | `KEEPER_PRIVATE_KEY`, `KEEPER_CHAIN_ID`, `KEEPER_ALLOW_MAINNET` | hosted keeper (off when unset) |
| MCP | `BLACKOUT_*` | see [MCP.md](MCP.md) |

Without an RPC override the app uses the official endpoint, then the keyless public fallback (`robinhood.drpc.org`
for 4663).

## Deploying to a live chain

Mainnet deploys go through a fork rehearsal (`contracts/script/rehearse-mainnet.sh`), require a Safe owner and
explicit acknowledgement env vars, and end with `contracts/script/preflight.sh --mainnet`. The full sequence is in
[OPERATIONS.md](OPERATIONS.md#mainnet-deployment-plan).

## Rebuilding circuits

```bash
pnpm --filter @blackout/circuits circuits:build   # nargo compile + bb verifier generation
pnpm --filter @blackout/circuits fixtures         # refresh contracts/test/fixtures/proofs.json
```

Generated verifiers under `contracts/src/proofs/verifiers/` must not be edited by hand.
