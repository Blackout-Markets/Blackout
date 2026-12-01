# Agent policy spec (M5a)

An agent acts for a user through a scoped session and never holds the root key.
Two layers enforce the same policy. If the offchain engine is bypassed, the onchain account still caps the loss.

## Onchain: `AgentAccount` (contracts/src/agents/AgentAccount.sol)

- ERC-4337 account (OZ `Account`, EntryPoint v0.9 address passed in). `owner` is the root key.
- `grantSession(agent, validAfter, validUntil, policyHash, calls[], limits[])` is owner only.
  - `calls`: allowed (target, selector) pairs. A target equal to the account itself is rejected, so a session cannot grant itself more.
  - `limits`: per token `perCall` and `daily` caps (UTC day, token units).
  - A new grant or `revokeSession` bumps the agent's epoch. That orphans every old permission and spend counter.
- `executeAsSession(agent, target, 0, data)` can be called by the agent EOA directly or by the EntryPoint.
  - The window must be active, value must be 0, and (target, selector) must be granted.
  - approve, transfer, transferFrom and increaseAllowance are decoded whatever the target. The token needs a limit, the recipient must be a granted target, and the amount must fit both caps.
  - So there is no withdraw path: tokens can only move to contracts the owner granted.
- userOp signatures:
  - 65 bytes: owner signature, may call anything.
  - `0x01 ‖ sig65`: session signature. callData must be `executeAsSession` naming the signer. The session window comes back as validAfter/validUntil.

## Offchain: `@blackout/agent-policy`

- `policyHash`: EIP-712 hash of `AgentPolicy` (domain "BLACKOUT Agent Policy" v1). The root signs it, and the onchain grant stores it.
- `evaluate(policy, request, agentSig, state)` runs the policy steps in order:
  authentication → session → action → market → amount → contract → proof → execute.
  It returns the first failing step with a reason (BAD_SIGNATURE, SESSION_*, ACTION_NOT_ALLOWED, WITHDRAW_FORBIDDEN, MARKET_NOT_ALLOWED, OVER_PER_TRADE, OVER_DAILY, TOO_MANY_OPEN_INTENTS, CONTRACT_NOT_ALLOWED, PROOF_REQUIRED).
  - Amounts are decimal strings with 6-decimal fixed point, never floats.
  - The agent signs `requestDigest(request)`, so an altered request fails authentication.
- `logEntry`: action, decision, step, reason, policy hash, request digest and an optional link.
  Market, notional, contract and proofs are left out on purpose.
- `toSessionGrant(policy, callMap, usdToken)`: builds the grantSession arguments. Only allowed actions on allowed contracts (plus the settlement token) are included, and WITHDRAW is never granted.

## Demo

    pkill -f anvil; anvil --code-size-limit 200000 --gas-limit 300000000 &
    (contracts) forge script script/DeployT1.s.sol --rpc-url http://127.0.0.1:8545 --private-key $K --broadcast
    DEMO_PRIVATE_KEY=$K pnpm --filter @blackout/agent-policy demo

## Limits (M5a)

- USD caps map 1:1 onto a single settlement token (USDG). Other tokens need their own limit.
- Market and open-intent limits are offchain only. The account sees calls, not markets.
- The demo uses the direct path (agent EOA pays gas). The 4337 validation is tested in forge without a bundler or EntryPoint deployment.
- Spend is counted at approve time, not at settlement. A refunded deal does not give back daily budget.

## Onchain proof run

`pnpm --filter @blackout/agent-policy proof` deploys a fresh AgentAccount, grants an agent key a small TSLA allowance and sends every case straight to `executeAsSession`, with no API or policy engine in between. On mainnet 4663 all 14 checks passed: two in-limit approves landed, and OverPerCall, RecipientNotGranted, CallNotAllowed, OverDaily and SessionInactive (after `revokeSession`) are contract reverts recorded onchain. Funds were returned. Results: `contracts/deployments/agent-proof-4663.json`, shown on the Agents page.

## Shielded agent

AgentAccount limits do not cover the shielded vault. `ShieldedVault.transact` is permissionless and the payout recipient is bound only by the proof, so anyone holding a note's spend key can withdraw it anywhere. A grant on the account cannot stop that, so the bound is the note itself:

1. The agent gets its own random shielded keys. It never holds the owner's keys.
2. The owner privately transfers an allowance note to the agent's shielded address. Even if the agent or its host is compromised, the most it can lose onchain is that allowance.
3. `ShieldedAgent.plan` (`@blackout/shielded`) checks every spend before a proof is generated: the asset, payout only to owner-listed addresses (normally the AgentAccount, which then funds escrow under its normal session limits), per-call and daily caps, and expiry. Change goes back to the agent. Returning funds to the owner is always allowed.
4. Once the grant expires, `autoAction` privately returns the rest to the owner.

MCP: `blackout_shielded_balance` (read-only) and `blackout_shielded_move` (`to_account` or `return_to_owner`, with `dryRun` and `idempotencyKey`). Both are enabled only when the host passes `shielded` in `McpContext`.

Run it locally with real proofs: deploy the vault with `LOCAL_TEST_TOKEN=yes`, then `RPC_URL=… DEMO_PRIVATE_KEY=… pnpm --filter @blackout/shielded agent-demo`. The run checks owner deposit, the allowance, an agent payout to the AgentAccount, refusals for a stranger recipient and the daily cap, that a rogue agent cannot spend the owner's notes, and the return to the owner on expiry. It needs no contract change, so nothing goes through Safe or the timelock.

The same run on mainnet 4663 (TSLA, unit 1e13, `DEMO_CONFIRM=4663`, `DEMO_RECOVERY` for the throwaway keys, `DEMO_SEED_TXS` because public RPCs cap `eth_getLogs`) passed every step, then cleaned up: all TSLA went back to the deployer. Results: `contracts/deployments/agent-shielded-proof-4663.json`, shown on the Agents page.

Limits: the caps in step 3 run in the agent's process. A rogue agent that skips them is still bounded by the allowance in step 2, but not by the caps. Keep allowances small and top them up as needed.
