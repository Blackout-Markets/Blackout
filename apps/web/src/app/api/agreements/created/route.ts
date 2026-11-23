import { readJson, clientFor, parseChainId } from "@/lib/server/receipts";
import { keccak256, toBytes, type Address, type Hex } from "viem";

export const dynamic = "force-dynamic";

const TOPIC = keccak256(toBytes("SettlementCreated(bytes32,address,bytes32)"));

/** GET /api/agreements/created?chainId=&tx= -> the agreement id emitted by SettlementFactory in that tx. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const chainId = parseChainId(q.get("chainId"));
  const tx = q.get("tx") ?? "";
  if (chainId === undefined || !/^0x[0-9a-fA-F]{64}$/.test(tx)) return Response.json({ error: "chainId and tx required" }, { status: 400 });
  const dep = await readJson(`chain-${chainId}.json`);
  const client = clientFor(chainId);
  if (!dep?.SettlementFactory || !client) return Response.json({ deployed: false }, { status: 404 });
  const r = await client.getTransactionReceipt({ hash: tx as Hex }).catch(() => null);
  const log = r?.logs.find((l) => l.address.toLowerCase() === (dep.SettlementFactory as Address).toLowerCase() && l.topics[0] === TOPIC);
  return Response.json({ id: log?.topics[1] ?? null }, { headers: { "cache-control": "no-store" } });
}
