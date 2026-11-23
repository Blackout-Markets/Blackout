import { NextResponse, type NextRequest } from "next/server";
import { RelayError } from "@blackout/private-rfq";
import { relay } from "@/lib/server/relay";

/**
 * Private Coordination relay API (dev). Every write and every inbox read is an EIP-712 signed request; the relay
 * checks signatures, invitations, expiry and state, and only ever handles ciphertext for sizes and quotes.
 *
 *   POST /api/coordination/key      register a coordination public key
 *   POST /api/coordination/rfq      open an RFQ with per-invitee encrypted invitations
 *   POST /api/coordination/quote    submit an encrypted quote
 *   POST /api/coordination/counter  maker sends an encrypted counter price on one quote
 *   POST /api/coordination/revise   quoter replaces its quote (e.g. at the countered price)
 *   POST /api/coordination/accept   maker accepts one quote (binds its terms hash)
 *   POST /api/coordination/cancel   maker cancels
 *   POST /api/coordination/link     a party links the on-chain settlement id
 *   POST /api/coordination/inbox    signed read of the caller's RFQs
 *   GET  /api/coordination/key?owner=0x..   public key lookup
 *   GET  /api/coordination/status   counts only
 */

const MAX_BODY = 256 * 1024;

const WRITES = {
  key: (b: unknown) => relay.registerKey(b),
  rfq: (b: unknown) => relay.openRfq(b),
  quote: (b: unknown) => relay.submitQuote(b),
  counter: (b: unknown) => relay.counter(b),
  revise: (b: unknown) => relay.revise(b),
  accept: (b: unknown) => relay.accept(b),
  cancel: (b: unknown) => relay.cancel(b),
  link: (b: unknown) => relay.linkSettlement(b),
  inbox: (b: unknown) => relay.inbox(b),
} as const;

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(req: NextRequest, ctx: RouteContext<"/api/coordination/[action]">) {
  const { action } = await ctx.params;
  const handler = WRITES[action as keyof typeof WRITES];
  if (!handler) return fail(404, "unknown action");
  const text = await req.text();
  if (text.length > MAX_BODY) return fail(413, "request too large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail(400, "body is not JSON");
  }
  try {
    return NextResponse.json(await handler(body), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof RelayError) return fail(e.status, e.message);
    console.error("coordination relay", e);
    return fail(500, "relay error");
  }
}

export async function GET(req: NextRequest, ctx: RouteContext<"/api/coordination/[action]">) {
  const { action } = await ctx.params;
  if (action === "status") {
    return NextResponse.json(
      { mode: "PRIVATE_COORDINATION", storage: "memory", ...relay.store.stats() },
      { headers: { "cache-control": "no-store" } },
    );
  }
  if (action === "key") {
    const owner = req.nextUrl.searchParams.get("owner") ?? "";
    if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) return fail(400, "owner must be an address");
    const k = relay.getKey(owner);
    return k ? NextResponse.json(k, { headers: { "cache-control": "no-store" } }) : fail(404, "no key registered");
  }
  return fail(404, "unknown action");
}
