# TypeScript SDK (`@blackout/sdk`)

Source: [`packages/sdk/src/index.ts`](../packages/sdk/src/index.ts). The SDK is a workspace package and is not
published to npm yet: use it inside this monorepo (`"@blackout/sdk": "workspace:*"`) or copy `packages/sdk`,
`packages/private-rfq` and `packages/schemas`.

## Client

```ts
import { Blackout } from "@blackout/sdk";
import { deriveCoordinationKey } from "@blackout/private-rfq";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.KEY as `0x${string}`);
const signer = { address: account.address, signTypedData: (x: unknown) => account.signTypedData(x as never) };
const chainId = 4663;

const bk = new Blackout({
  baseUrl: "https://blackoutmarkets.xyz", // the SDK appends /api/v1
  chainId,
  signer,                                     // signs EIP-712 coordination requests
  coordinationKey: await deriveCoordinationKey(signer, chainId), // X25519 key to open sealed RFQs/quotes
  walletClient,                               // only needed for settlement.execute
  publicClient,
  apiKey: process.env.BLACKOUT_API_KEY,       // x-api-key; required for webhooks
});
await bk.keys.register();                     // publish the coordination public key once
```

Errors from the API throw `BlackoutApiError` (`status`, `code`, `message`).

## Safety model

- Coordination requests are signed locally. The server never sees a private key and never sends a transaction.
- Every method that moves money returns an unsigned `PreparedTx` with a plain-language `summary` (and any ERC-20
  approval it needs). Nothing is sent until `settlement.execute(tx, { confirm: true })`.
- `execute` checks wallet == `tx.from` and the chain, simulates first, and sends an approval only if allowance is
  short. `dryRun: true` sends nothing.

## Namespaces

| Namespace | Methods |
| --- | --- |
| `markets` | `list()`, `get(symbolOrAddress)` |
| `keys` | `register()`, `get(owner)` |
| `rfq` | `open(n)`, `inbox()`, `get(id)`, `openInvitation(id)`, `quote(id, payAmount, opts)`, `getQuotes(id)`, `accept(id, quote)`, `counter(quote, payAmount, opts)`, `getCounters(id)`, `revise(id, replaces, payAmount, opts)`, `cancel(id)`, `linkSettlement(id, settlementId)` |
| `settlement` | `get(id)`, `prepareFund(id, terms)`, `prepareGasless(id, terms)`, `prepareFundFor(...)`, `prepareRefund(id, terms)`, `execute(tx, opts)` |
| `receipts` | `get(settlementId)` |
| `agreements` | `templates()`, `prepare(input)`, `status(id, agreement)`, `prepareAttest(id)`, `prepareFinalize(id, agreement)`, `prepareRefund(id, agreement)` |
| `webhooks` | `create(url, events)`, `list()`, `remove(id)`, `deliveries(id)`, `test(id)` |
| `agents` | `policy(agent, account, token?)`, `simulate(args)` |

Also exported: `verifyWebhook`, `WEBHOOK_EVENTS`, `readAuth`, `policyTypedData`, `BlackoutApiError`,
`UnsafeActionError`.

## Private RFQ, end to end

Maker:

```ts
const tsla = await bk.markets.get("TSLA");
const { rfqId, body } = await bk.rfq.open({
  market: tsla.tokenAddress,
  side: "BUY",
  size: 2n * 10n ** 18n,                  // base units of the market token
  limitPayAmount: 900n * 10n ** 6n,       // worst acceptable total (max for BUY)
  settlementAsset: USDG,
  ttlSeconds: 600,
  invitees: [dealerA, dealerB],           // addresses; public keys are looked up
});
// size and limit travel only as ciphertext; `body` (plaintext) stays with you

const quotes = await bk.rfq.getQuotes(rfqId); // decrypted locally, checked against the commitment
const best = quotes.sort((a, b) => Number(BigInt(a.body.terms.payAmount) - BigInt(b.body.terms.payAmount)))[0];
await bk.rfq.accept(rfqId, best);
```

Taker (invited dealer):

```ts
const { item, body } = await bk.rfq.openInvitation(rfqId);   // decrypt the RFQ sealed to you
await bk.rfq.quote(rfqId, 880n * 10n ** 6n, { settleBy: Math.floor(Date.now() / 1000) + 3600 });
```

Settle (both sides):

```ts
const tx = await bk.settlement.prepareFund(settlementId, terms);
console.log(tx.summary);
await bk.settlement.execute(tx, { confirm: true });   // escrow swaps atomically when the second side funds
```

Negotiation: `rfq.counter` (maker, price sealed to the quoter), `rfq.getCounters` and `rfq.revise` (quoter).

## Agreements

```ts
const { templates } = await bk.agreements.templates();
const { agreement, steps } = await bk.agreements.prepare({
  template: "time_lock",
  params: { unlockAt },
  payee, asset: TSLA, amount: 10n ** 18n, deadline: unlockAt + 30 * 86400,
});
for (const tx of steps) await bk.settlement.execute(tx, { confirm: true });  // approve, create
// id = topics[1] of SettlementFactory.SettlementCreated in the create receipt
const s = await bk.agreements.status(id, agreement);  // per-condition met, canFinalize, canRefund
```

Template names and parameters: [CONTRACTS.md](CONTRACTS.md#agreement-templates), [API_SPEC.md](API_SPEC.md#agreements-agreementengine-templates).

## Agents

```ts
const p = await bk.agents.policy(agentKey, agentAccount, USDG); // on-chain session + remaining limits
const r = await bk.agents.simulate({ policy, policySignature, request, sign }); // dry-run, nothing executes
```

To let an AI model drive these calls, use the [MCP server](MCP.md).

## Tests

```bash
pnpm --filter @blackout/sdk test
RPC_URL=http://127.0.0.1:8545 pnpm --filter @blackout/sdk e2e   # local chain + app
```
