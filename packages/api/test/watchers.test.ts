import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { watchAgentAccounts, watchEscrow, watcherCheck, watchVault, WebhookHub } from "../src/index";

const A = "0x00000000000000000000000000000000000000aa" as const;
const B = "0x00000000000000000000000000000000000000bb" as const;
const AGENT = "0x00000000000000000000000000000000000000cc" as const;
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as const;

/** Minimal client: a fixed head and whatever logs the test queues; records the address filter it was asked for. */
const fakeClient = (logs: Record<string, unknown>[], head = 10n) => {
  const asked: unknown[] = [];
  let fail = false;
  const client = {
    getBlockNumber: async () => {
      if (fail) throw new Error("HTTP request failed.\nURL: …");
      return head;
    },
    getContractEvents: async (q: { address: unknown }) => {
      asked.push(q.address);
      return logs.splice(0);
    },
  } as unknown as PublicClient;
  return { client, asked, breakRpc: () => (fail = true) };
};
const log = (eventName: string, args: Record<string, unknown>, i: number, address: string = A) => ({
  eventName,
  args,
  address,
  transactionHash: H(0xbeef),
  logIndex: i,
  blockNumber: 7n,
});

const capture = () => {
  const sent: { type: string; data: Record<string, unknown> }[] = [];
  const hub = new WebhookHub({
    allowInsecure: true,
    fetch: (async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body));
      sent.push({ type: b.type, data: b.data });
      return new Response(null, { status: 200 });
    }) as typeof fetch,
  });
  return { hub, sent };
};

describe("watchEscrow", () => {
  it("keeps the settlement.* mapping after the generic-watcher refactor", async () => {
    const { hub, sent } = capture();
    hub.subscribe("ops", "http://ops.test/h", ["settlement.funded", "settlement.finalized", "settlement.refunded"]);
    const { client } = fakeClient([
      log("Funded", { settlementId: H(5), party: B }, 0),
      log("SettlementReceipt", { settlementId: H(5), receiptHash: H(6) }, 1),
      log("Refunded", { settlementId: H(7) }, 2),
    ]);
    const w = watchEscrow(hub, { client, chainId: 31337, fromBlock: 1n, escrow: A });
    expect(await w.poll()).toBe(3);
    await hub.flush();
    expect(sent.map((s) => s.type)).toEqual(["settlement.funded", "settlement.finalized", "settlement.refunded"]);
    expect(sent[1]!.data).toMatchObject({ settlementId: H(5), escrow: A, receiptHash: H(6) });
    expect(watcherCheck(w).name).toBe("watcher:31337:escrow");
  });
});

describe("watchVault", () => {
  it("maps commitments and nullifiers to public-only payloads, once per log", async () => {
    const { hub, sent } = capture();
    hub.subscribe("ops", "http://ops.test/h", ["shielded.commitment", "shielded.nullifier"]);
    const logs = [
      log("NewNullifier", { nullifier: H(1) }, 0),
      log("NewCommitment", { commitment: H(2), index: 4n, encryptedOutput: "0xdeadbeef" }, 1),
      log("DepositCapSet", { token: B, cap: 1n }, 2),
    ];
    const { client } = fakeClient([...logs]);
    const w = watchVault(hub, { client, chainId: 31337, fromBlock: 1n, vault: A });
    expect(await w.poll()).toBe(2);
    await hub.flush();
    expect(sent.map((s) => s.type)).toEqual(["shielded.nullifier", "shielded.commitment"]);
    expect(sent[1]!.data).toMatchObject({ vault: A, commitment: H(2), index: 4, blockNumber: 7 });
    expect(JSON.stringify(sent)).not.toContain("deadbeef"); // encrypted note never forwarded
    expect(w.stats()).toMatchObject({ kind: "vault", nextBlock: "11", errors: 0, emitted: 2 });
  });
});

describe("watchAgentAccounts", () => {
  it("filters by the explicit account list and emits session.* events", async () => {
    const { hub, sent } = capture();
    hub.subscribe("ops", "http://ops.test/h", ["session.granted", "session.revoked", "session.executed"]);
    const { client, asked } = fakeClient([
      log("SessionGranted", { agent: AGENT, epoch: 1n, policyHash: H(9), validAfter: 0, validUntil: 100 }, 0, B.toLowerCase()),
      log("SessionExecuted", { agent: AGENT, policyHash: H(9), target: A, selector: "0x12345678" }, 1, B),
      log("SessionRevoked", { agent: AGENT, epoch: 2n }, 2, B),
    ]);
    const w = watchAgentAccounts(hub, { client, chainId: 31337, fromBlock: 1n, accounts: [A, B] });
    expect(await w.poll()).toBe(3);
    expect(asked[0]).toEqual([A, B]);
    await hub.flush();
    expect(sent.map((s) => s.type)).toEqual(["session.granted", "session.executed", "session.revoked"]);
    expect(sent[0]!.data).toMatchObject({ account: B, agent: AGENT, epoch: 1, policyHash: H(9), validUntil: 100 });
    expect(sent[2]!.data).toMatchObject({ account: B, epoch: 2 });
  });

  it("feeds a distinct watcher check that fails when the RPC breaks", async () => {
    const { hub } = capture();
    const { client, breakRpc } = fakeClient([]);
    const w = watchAgentAccounts(hub, { client, chainId: 31337, fromBlock: 1n, accounts: [A] });
    let t = 1_800_000_000;
    const check = watcherCheck(w, 60, () => t);
    expect(check.name).toBe("watcher:31337:agents");
    await w.poll();
    t = Math.floor(Date.now() / 1000);
    expect((await check.run()).ok).toBe(true);
    breakRpc();
    await expect(w.poll()).rejects.toThrow();
    t += 120;
    const r = await check.run();
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("HTTP request failed.");
    expect(r.detail).not.toContain("URL");
  });
});
