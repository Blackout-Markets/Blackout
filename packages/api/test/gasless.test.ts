import { describe, expect, it } from "vitest";
import { CoordinationRelay } from "@blackout/private-rfq";
import { createApi } from "../src/index";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const ID = `0x${"11".repeat(32)}`;
const terms = { buyer: A(1), seller: A(2), payToken: A(3), payAmount: "1", deliverToken: A(4), deliverAmount: "1", deadline: 2_000, salt: `0x${"00".repeat(32)}` };

/** An escrow deployed before `fundFor`: the FUND_TYPEHASH read reverts. */
const oldEscrow = {
  readContract: async ({ functionName }: { functionName: string }) => {
    if (functionName === "FUND_TYPEHASH") throw new Error("execution reverted");
    throw new Error(`unexpected read ${functionName}`);
  },
};
const api = createApi({
  relay: new CoordinationRelay({ chainIds: [31337] }),
  defaultChainId: 31337,
  chainIds: [31337],
  markets: () => [],
  escrow: async () => A(9) as `0x${string}`,
  client: () => oldEscrow as never,
  receipt: async () => ({ ok: false, status: 404, error: "n/a" }),
  rateLimit: { anonymous: 0 },
  now: () => 1_000,
});
const post = async (path: string, body: unknown) => {
  const r = await api(new Request(`http://x/api/v1${path}?chainId=31337`, { method: "POST", body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as { error?: { code: string } } };
};

describe("gasless funding", () => {
  it("reports GASLESS_NOT_DEPLOYED on an escrow without fundFor instead of preparing a call that would revert", async () => {
    for (const path of [`/settlements/${ID}/gasless`, `/settlements/${ID}/fund-for`]) {
      const r = await post(path, { from: A(2), party: A(2), terms, signature: "0x01" });
      expect(r.status).toBe(409);
      expect(r.body.error?.code).toBe("GASLESS_NOT_DEPLOYED");
    }
  });
});
