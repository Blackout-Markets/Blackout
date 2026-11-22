import { NextResponse, type NextRequest } from "next/server";
import { lookupReceipt, parseChainId } from "@/lib/server/receipts";

/**
 * GET /api/receipts/:settlementId?chainId=46630[&block=N]  (block: where SettlementReceipt was emitted; skips the log scan)
 * Machine-readable BlackoutReceipt (docs/RECEIPT_SPEC.md), rebuilt from chain data on every request.
 * 404 until the settlement has emitted SettlementReceipt.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/receipts/[id]">) {
  const { id } = await ctx.params;
  const chainId = parseChainId(req.nextUrl.searchParams.get("chainId"));
  if (chainId === undefined) {
    return NextResponse.json({ error: "unsupported chainId" }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const r = await lookupReceipt(chainId, id, req.nextUrl.searchParams.get("block"));
  return r.ok
    ? NextResponse.json(r.receipt, { headers: { "cache-control": "no-store" } })
    : NextResponse.json({ error: r.error }, { status: r.status, headers: { "cache-control": "no-store" } });
}
