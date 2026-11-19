import { monitor, webhookHub } from "@/lib/server/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness + dependency health for uptime probes. 503 when a critical check is firing. `?fresh=1` re-evaluates now. */
export async function GET(req: Request) {
  void webhookHub; // make sure watchers are registered before the first evaluation
  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  const snap = fresh ? await monitor.evaluate() : monitor.snapshot();
  return Response.json(snap, { status: snap.status === "down" ? 503 : 200, headers: { "cache-control": "no-store" } });
}
