# Agent policy spec (M5a)

Brief §11.1–11.2. An agent acts for a user through a scoped session and never holds the root key.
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
- `evaluate(policy, request, agentSig, state)` runs the §11.2 steps in order:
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
