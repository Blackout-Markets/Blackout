import { governanceState } from "@/lib/server/governance";
import { parseChainId } from "@/lib/server/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owners, timelock delay and queued timelocked changes for one chain (M7c). Read-only, no key. */
export async function GET(req: Request) {
  const chainId = parseChainId(new URL(req.url).searchParams.get("chainId"));
  if (chainId === undefined) return Response.json({ error: "unsupported chainId" }, { status: 400 });
  try {
    return Response.json(await governanceState(chainId), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("governance read", e);
    return Response.json({ error: "chain read failed" }, { status: 502 });
  }
}
