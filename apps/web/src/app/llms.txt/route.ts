import { llmsTxt, originOf } from "@/lib/server/discovery";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return new Response(await llmsTxt(originOf(req)), {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
  });
}
