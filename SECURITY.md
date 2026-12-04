# Security policy

## Reporting a vulnerability

Preferred: open a private report with GitHub's **Report a vulnerability** button
(https://github.com/Blackout-Markets/Blackout/security/advisories/new). Only maintainers can see it.
Or email **blackouttt@proton.me**. Please do not open a public issue, post on social media, or test against other
users' funds.

Include what you can:
- affected component (contract + address and chain id, circuit, SDK package, web route or API endpoint);
- impact and the steps or a proof of concept that reproduce it;
- the commit or deployment you tested against.

Proton Mail to Proton Mail is end-to-end encrypted. From another provider, ask for a PGP key in a first message
without details.

What to expect:
- acknowledgement within 72 hours;
- a triage decision (severity and whether it is in scope) within 7 days;
- for a confirmed issue, a fix or mitigation plan and a coordinated disclosure date. Default embargo is 90 days,
  shorter once a fix ships. You are credited in the post-mortem unless you prefer not to be.

While a report is open, operators can pause new activity without touching user funds (lower deposit caps,
delist modules or assets, disable proof types; see `docs/OPERATIONS.md` "Incident response"). Contracts have no
upgrade path and no admin withdrawal, so a fix means a redeploy that users move to themselves.

## Scope

In scope:
- contracts under `contracts/src` (including the generated UltraHonk verifiers) and their deployments listed in
  `contracts/deployments/*.json`;
- Noir circuits under `circuits/`;
- packages under `packages/` (SDK, proofs, shielded wallet, private RFQ, API);
- the web app and its API routes (`apps/web`).

Out of scope:
- third-party infrastructure (RPC providers, the Robinhood Chain sequencer, wallets, Safe);
- the market data shown on /markets (Robinhood registry, logos);
- testnet-only issues that cannot affect mainnet, denial of service by volume, missing best-practice headers
  without a concrete exploit, and social engineering.

## Status

BLACKOUT has had an internal review (`docs/SECURITY_REVIEW.md`), not an external audit. Mainnet deployment is
gated on one (`docs/OPERATIONS.md` "Mainnet deployment plan"). Testnet (chain 46630) contracts hold test tokens
only.
