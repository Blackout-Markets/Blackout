import { apiV1 } from "@/lib/server/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => apiV1(req);
export const POST = (req: Request) => apiV1(req);
export const DELETE = (req: Request) => apiV1(req);
