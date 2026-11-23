import { openApi, originOf } from "@/lib/server/discovery";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return Response.json(await openApi(originOf(req)), { headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
}
