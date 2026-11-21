# BLACKOUT operations: incident response, mainnet plan, launch checklist

Brief §32 Phase 6. This page states what the contracts can and cannot do in an incident. It does not assume
levers that do not exist.

## What the owner can actually do

None of the contracts has a pause, an upgrade path or an admin withdraw (brief §7.2). Funds already in an escrow
or in the vault can only leave through the user paths: settle, refund after deadline, shielded withdraw. Every
lever below stops new exposure. None of them moves or freezes user funds.

| Lever | Call (owner) | Effect | Does not |
|---|---|---|---|
| Stop new settlements on a module | `SettlementFactory.setModule(escrow or engine, false)` | factory refuses new deals through it | touch open deals; refunds still work |
| Delist an asset | `SettlementFactory.setAsset(token, false)` | no new deals in that token | affect existing deals |
| Delist a condition | `SettlementFactory.setCondition(cond, false)` | no new agreements using it | change conditions already bound |
| Stop vault deposits | `ShieldedVault.setDepositCap(token, 0)` | deposits of that token revert | block transfers or withdrawals |
| Disable a proof type | `ProofRegistry.setProofTypeActive(type, false)` | no new proofs of that type recorded | rebind the verifier (binding is permanent) |
| Kill an agent session | `AgentAccount.revokeSession(agent)` (account owner) | epoch bump, every outstanding session op fails | need the platform; the user's own key does it |

## Governance: AdminGate + timelock (M7a)

`script/DeployGovernance.s.sol` deploys an OpenZeppelin `TimelockController` with the Safe as both proposer and
executor and no admin, plus `AdminGate` (`contracts/src/governance/AdminGate.sol`). The gate then becomes the
single owner of SettlementFactory, ShieldedVault and ProofRegistry. Owner power is split by direction:

| Direction | Who | Delay | Calls |
|---|---|---|---|
| Tighten | guardian (Safe) | none | `delistModule`, `delistAsset`, `delistCondition`, `lowerDepositCap` (strictly lower), `disableProofType` |
| Anything else | timelock only | `MIN_DELAY` (default 2 days, at least 1 day off-local) | `AdminGate.execute(target, data)`: listing, raising caps, re-enabling, `transferOwnership` |

Incident levers stay instant. Anything that adds exposure is visible on chain for the whole delay before it can
run, so users can exit. The timelock has no admin, which means a change to the delay itself also goes through
the delay. To loosen, the Safe calls `schedule(gate, 0, execute(...), 0, salt, delay)` on the timelock, waits,
then calls `execute` with the same arguments.

Handover. If the deployer still owns the contracts (local, testnet), the script hands ownership to the gate in
the same run. If a Safe already owns them, the Safe calls `transferOwnership(gate)` on each of the three
contracts and then anyone calls `gate.accept(contract)`. `preflight.sh` reads
`deployments/governance-chain-<id>.json` and requires the gate as owner, the timelock and guardian wired, and
the recorded delay. With `--mainnet` it also requires a delay of at least 1 day and a contract guardian, and it
FAILS when governance is missing.

## Incident response

Severity follows `/api/health`. A `critical` check is user-visible, and its alert pages someone. A `warning`
is degraded service.

1. Detect. The alert arrives at `BLACKOUT_ALERT_WEBHOOK_URL` (API_SPEC "Health and alerting"), or someone
   reports it to the security contact (blackouttt@proton.me, see `SECURITY.md`).
2. Triage within 30 minutes. Decide which case it is:
   (a) infra: RPC down, stale head, watcher or webhook backlog;
   (b) wrong deployment: a `code:` check is failing;
   (c) contract or circuit bug, or active exploit.
3. Contain:
   (a) Switch RPC (the fallback is configured in `@blackout/chains`). Restart the web process after any
       deployments change.
   (b) Fix the deployments json. Run `script/preflight.sh`. Restart.
   (c) Pull the levers above in this order, all from the Safe through the gate (instant):
       1. `lowerDepositCap(token, 0)`;
       2. `delistModule` on the affected module;
       3. `disableProofType`.
       Post a status notice telling users to refund or withdraw through the app. The frontend can also hide
       entry points, but the contracts remain callable directly.
4. Recover. A contract bug means redeploying with new addresses. There is no upgrade. Users exit the old
   contracts themselves through the normal paths. Keep the old addresses in deployments history and the
   receipt lookup so old receipts still verify.
5. Post-mortem within 7 days. Add the regression as a forge test or invariant. Update SECURITY_REVIEW.

### Alert playbook

Every alert names the event and its location. The first step is always the same: open the tx in the explorer and
check whether it was signed by one of us as part of a planned change (the Safe queue at app.safe.global shows who
signed). Planned and expected: acknowledge it in the channel and stop there. Unplanned: follow the row below.

| Alert (Discord) | Meaning | If it is not ours |
|---|---|---|
| `CallScheduled` (WARN) | a loosening change is queued on the timelock and can run after the delay (testnet 1 day, mainnet 2 days) | Decode the calldata (`cast 4byte-decode`). The Safe cancels it with `timelock.cancel(id)` before the delay ends. In parallel, treat the Safe as compromised (see "Key compromise"). |
| `Executed` via gate, `OwnershipTransferStarted`/`Transferred`, `RoleGranted`/`Revoked`, `MinDelayChange` (CRITICAL) | ownership or the governance wiring changed | Case (c): pull the levers (cap 0, delist) from the guardian immediately, post a notice telling users to withdraw, then rotate the Safe signers. |
| `owner … is not the AdminGate`, `pending owner`, `gate timelock/guardian changed`, `delay != recorded` (CRITICAL) | invariant broken, live state no longer matches `deployments/` | Same as the row above. If it is ours (planned redeploy), update `deployments/governance-chain-<id>.json` and run `preflight.sh`. |
| `Tightened`, `… enabled`, `deposit cap set`, `ProofTypeRegistered` (WARN) | a lever was pulled or a listing changed | Tighten is harmless on its own, but an unplanned tighten means a guardian key is being used: check the Safe. An unplanned listing must have come through the timelock and should have shown up earlier as `CallScheduled`; if it did not, treat it as CRITICAL. |
| `N refunds/cancels in window` (WARN) | many deals unwound at once | Check whether one counterparty, asset or condition is involved (escrow events in the explorer). A bad condition or feed → `delistCondition`. A bad asset → `delistAsset`. |
| `rpc unreachable`, `logs … failed`, `monitor blind` (CRITICAL) | the monitor cannot see the chain; nothing is known about the chain | Check the RH chain status and the run log. The state does not advance, so the next good run rescans the gap. Two red runs in a row with the chain itself up: switch `RPC_URL` in `.github/workflows/monitor.yml`. |
| `web … down` (CRITICAL) / `degraded` (WARN) from `uptime.py` | `/api/health` is unreachable, or a check is failing | Railway dashboard → deploy logs, then restart or roll back to the last good deploy. Funds are not at risk: the contracts stay usable directly. Degraded: the `failing=[…]` list names the check (API_SPEC "Health and alerting"). |

Acknowledge each alert in the channel with who checked it and the result, so the next person does not check it again.

Key compromise. If the owner Safe has fewer signers left than its threshold, the attacker's power is the levers
table: halting new activity instantly, or queuing loosening changes on the timelock, which stay visible (`CallScheduled`
alert) for the whole delay so users can exit. They cannot take escrowed or shielded funds. Rotate with `transferOwnership` plus
`acceptOwnership` (Ownable2Step) from the Safe. A compromised agent key: the account owner calls `revokeSession`.

## Mainnet deployment plan

Preconditions:
- External audit of contracts and circuits, with its report id in `AUDIT_REF`. Scope: `docs/AUDIT_SCOPE.md`; hand-off
  bundle (sha256 manifest, toolchain, tests, verifier reproducibility): `contracts/script/audit-bundle.sh`. The audited
  commit and the release commit must match, or the diff must be reviewed by the auditor.
- Every finding closed or accepted in SECURITY_REVIEW.
- Testnet (46630) running for at least 2 weeks with monitoring live.

0. Rehearse on a fork first: `RH_MAINNET_RPC_URL=… ./script/rehearse-mainnet.sh` (local anvil fork of 4663, never
   broadcasts). It creates a 2-of-3 Safe, runs DeployShielded → DeployT1 → DeployGovernance with the mainnet guards and
   the real TSLA/AMZN/NVDA Stock Tokens, requires `preflight.sh --mainnet` to pass, then proves through Safe
   `execTransaction`s that the deployer has no power, a cap can be tightened instantly, a raise via the guardian path
   reverts, and a raise via the timelock only executes after 48 h. Must end `rehearsal PASSED` on the release commit.
1. Owner: a Safe, at least 2-of-3, signers on hardware wallets. The deploy scripts refuse an EOA owner on
   mainnet (`OWNER must be a Safe`). An EIP-7702-delegated EOA (code `0xef0100…`) counts as an EOA in the scripts
   and in preflight: it is still one private key.
2. Deploy from a fresh deployer key that has no other role:
   `I_UNDERSTAND_MAINNET=yes AUDIT_REF=<id> OWNER=<safe> ASSETS=… forge script script/DeployT1.s.sol …`,
   then the same for `DeployShielded.s.sol` with `CAPS`. Start the caps low and raise them in steps.
3. From the Safe, `acceptOwnership()` on SettlementFactory, ShieldedVault and ProofRegistry.
4. Verify the source on the explorer: `forge verify-contract`. See the `evm-contract-deploy-verify` workflow.
5. `RPC_URL=<mainnet> ./script/preflight.sh --mainnet` must pass.
6. Commit the deployments json, deploy the web app, and confirm `GET /api/health` is 200 with every check ok.
7. Do a small real settlement and a shielded deposit/withdraw. Check the receipt at `/receipts/<id>`.

2b. `GUARDIAN=<safe> MIN_DELAY=172800 forge script script/DeployGovernance.s.sol …`. The Safe hands
    ownership to the gate (see Governance). Do this before step 3, so the Safe accepts ownership and then
    passes it on to the gate.

## Launch checklist

- [ ] Audit report published; `AUDIT_REF` set
- [ ] SECURITY_REVIEW: no open finding above informational
- [ ] CI green on the release commit (fmt, forge with invariants, slither, gitleaks, pnpm audit, build)
- [ ] Testnet run ≥ 2 weeks, no unresolved critical alert
- [ ] AdminGate + timelock deployed; the gate owns all three contracts; a timelocked cap raise was rehearsed on testnet
- [ ] Owner Safe set up; signers tested a dry-run `setDepositCap` on testnet
- [ ] `rehearse-mainnet.sh` PASSED on the release commit (fork of 4663)
- [ ] `preflight.sh --mainnet` PASSED (paste output into the release notes)
- [ ] Contracts verified on the explorer
- [ ] `BLACKOUT_ALERT_WEBHOOK_URL` routes to an on-call channel; a test alert was received
- [ ] `BLACKOUT_WATCH_ACCOUNTS` set for platform-operated agent accounts
- [ ] API keys rotated (`BLACKOUT_API_KEYS`); no anvil or test key in any env
- [x] SECURITY.md with a monitored security contact (blackouttt@proton.me)
- [ ] External uptime probe on `/api/health` (no in-app status page) and user exit instructions (refund / withdraw) drafted
- [ ] Privacy wording matches what shipped (ARCHITECTURE "Decisions": "BLACKOUT Mode" only with all of brief §15)

## On-chain monitor

`contracts/script/monitor.py` is read-only (no keys). Each run checks invariants (every owned contract owned by the
AdminGate, no pending transfer, gate wired to the recorded timelock/guardian, timelock delay unchanged) and classifies
every event of the deployment in a block window:

- CRITICAL: ownership moves, timelock role/delay changes, anything executed through the gate, RPC/log failures
- WARN: allow-list additions, cap raises, proof types registered/activated, timelock calls scheduled (review within the
  delay), refunds/cancels at or above `MONITOR_REFUND_THRESHOLD` (default 3)
- INFO: settlement and vault activity counts

Exit 0 OK / 1 WARN / 2 CRITICAL. Run it from cron, resuming with a state file, alerts to Discord/Slack:

    */5 * * * * cd contracts && RPC_URL=… LOGS_RPC_URL=https://rpc.testnet.chain.robinhood.com \
      ALERT_WEBHOOK_URL=… python3 script/monitor.py --chain 46630 --state ~/.blackout-monitor.46630

Scheduled in `.github/workflows/monitor.yml` (testnet, every 15 min, state in the Actions cache, Discord via the
`ALERT_WEBHOOK_URL` repository secret). `LOGS_RPC_URL` should allow wide `eth_getLogs` ranges (Robinhood public RPC: 100k blocks; Alchemy free: 10, still works
by auto-splitting but slowly). On the testnet history the monitor reproduces every admin action: deploy ownership,
module/condition/asset listings, caps, proof types, the governance handover; a quiet window reports `monitor OK`.

