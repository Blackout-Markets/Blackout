import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";
import {
  acceptRequest,
  buildQuote,
  buildRfq,
  deriveCoordinationKey,
  keyRequest,
  openInvitation,
  openQuote,
  readRequest,
  termsFor,
  type InboxItem,
  type Signer,
} from "../src";

// Runs only against a live relay: RELAY_URL=http://localhost:3100 pnpm --filter @blackout/private-rfq test
const URL = process.env.RELAY_URL;
const CHAIN = 46630;
const NVDA = "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC" as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address; // USDG (docs cache), test value only

const wallet = (): Signer => {
  const a = privateKeyToAccount(generatePrivateKey());
  return { address: a.address, signTypedData: (x) => a.signTypedData(x as never) };
};

async function call<T>(action: string, body: unknown): Promise<T> {
  const r = await fetch(`${URL}/api/coordination/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = (await r.json()) as { error?: string };
  if (!r.ok) throw new Error(`${action} ${r.status}: ${j.error}`);
  return j as T;
}

describe.skipIf(!URL)("relay over HTTP", () => {
  it("open -> quote -> accept through the Next route handler", async () => {
    const [maker, taker] = [wallet(), wallet()];
    const [mk, tk] = [await deriveCoordinationKey(maker, CHAIN), await deriveCoordinationKey(taker, CHAIN)];
    await call("key", await keyRequest(maker, CHAIN, mk));
    await call("key", await keyRequest(taker, CHAIN, tk));
    const looked = (await (await fetch(`${URL}/api/coordination/key?owner=${taker.address}`)).json()) as { publicKey: Hex };
    expect(looked.publicKey).toBe(tk.publicKey);

    const size = 25n * 10n ** 18n;
    const { request } = await buildRfq(maker, CHAIN, {
      market: NVDA,
      side: "BUY",
      size,
      settlementAsset: USDG,
      ttlSeconds: 600,
      invitees: [{ address: taker.address, publicKey: looked.publicKey }],
    });
    await call("rfq", request);

    const [item] = await call<InboxItem[]>("inbox", await readRequest(taker, CHAIN));
    expect(item!.makerKey).toBe(mk.publicKey);
    const body = openInvitation(tk, taker.address, item!);
    expect(body.size).toBe(size.toString());
    const terms = termsFor(item!.rfq, size, taker.address, 4_300n * 10n ** 6n, Math.floor(Date.now() / 1000) + 3600);
    await call("quote", await buildQuote(taker, CHAIN, item!.rfq, item!.makerKey as Hex, terms, item!.rfq.expiresAt));

    const [mine] = await call<InboxItem[]>("inbox", await readRequest(maker, CHAIN));
    const q = mine!.quotes[0]!;
    expect(openQuote(mk, q).terms.payAmount).toBe(terms.payAmount);
    const res = await call<{ status: string }>("accept", await acceptRequest(maker, CHAIN, mine!.rfq.id as Hex, q.quoteId as Hex, q.quoteCommitment as Hex));
    expect(res.status).toBe("ACCEPTED");

    const status = await (await fetch(`${URL}/api/coordination/status`)).json();
    expect(JSON.stringify(status)).not.toContain(size.toString());
  });
});
