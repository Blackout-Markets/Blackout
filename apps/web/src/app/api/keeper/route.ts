import { keeperState } from "@/lib/server/keeper";

export const dynamic = "force-dynamic";

/** GET /api/keeper -> hosted keeper status: enabled, keeper address, last round, recent finalize/refund txs. No secrets. */
export async function GET() {
  return Response.json(keeperState(), { headers: { "cache-control": "no-store" } });
}
