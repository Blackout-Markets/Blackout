import { encodeFunctionData, getAddress, parseAbi, type PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { ADMIN_GATE_ABI, describeTimelockCall, governanceCheck, watchTimelock, WebhookHub } from "../src/index";

const TL = "0x00000000000000000000000000000000000000cc" as const;
const GATE = "0x00000000000000000000000000000000000000dd" as const;
const VAULT = "0x00000000000000000000000000000000000000ee" as const;
const TOKEN = "0x00000000000000000000000000000000000000ff" as const;
const ID = `0x${"11".repeat(32)}` as const;
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as const;

const inner = encodeFunctionData({ abi: parseAbi(["function setDepositCap(address,uint256)"]), functionName: "setDepositCap", args: [TOKEN, 7n] });
const outer = encodeFunctionData({ abi: ADMIN_GATE_ABI, functionName: "execute", args: [VAULT, inner] });
const log = (eventName: string, args: Record<string, unknown>, i: number) => ({ eventName, args, address: TL, transactionHash: H(0xabc + i), logIndex: i, blockNumber: 5n });

const setup = () => {
  const logs: Record<string, unknown>[] = [];
  let ts = 0n;
  let head = 10n;
  const client = {
    getBlockNumber: async () => head++,
    getContractEvents: async () => logs.splice(0),
    readContract: async () => ts,
  } as unknown as PublicClient;
  const hub = new WebhookHub({ allowInsecure: true });
  const sent: { type: string; data: Record<string, unknown> }[] = [];
  const orig = hub.emit.bind(hub);
  hub.emit = (type, chainId, data, key, only) => {
    const id = orig(type, chainId, data, key, only);
    if (id) sent.push({ type, data });
    return id;
  };
  const w = watchTimelock(hub, { client, chainId: 31337, fromBlock: 0n, timelock: TL });
  return { logs, w, sent, client, setTs: (v: bigint) => (ts = v) };
};

describe("timelock watcher + governance check (M7b)", () => {
  it("unwraps AdminGate.execute to the managed contract and selector", () => {
    const d = describeTimelockCall(GATE, outer);
    expect(d.via).toBe(getAddress(GATE));
    expect(d.target.toLowerCase()).toBe(VAULT);
    expect(d.selector).toBe(inner.slice(0, 10));
    expect(describeTimelockCall(GATE, "0x12345678").via).toBeUndefined();
  });

  it("scheduled -> warning with ETA; executed -> resolves; rescan never double-sends", async () => {
    const { logs, w, sent, client, setTs } = setup();
    const check = governanceCheck(31337, client, w, () => 1000);
    expect((await check.run()).ok).toBe(true);

    const sched = log("CallScheduled", { id: ID, index: 0n, target: GATE, value: 0n, data: outer, predecessor: H(0), delay: 3600n }, 0);
    logs.push(sched);
    await w.poll();
    expect(sent.map((e) => e.type)).toEqual(["governance.scheduled"]);
    expect(sent[0]?.data).toMatchObject({ id: ID, delay: 3600, selector: inner.slice(0, 10), via: getAddress(GATE) });

    setTs(4600n);
    const r = await check.run();
    expect(check.severity).toBe("warning");
    expect(r.ok).toBe(false);
    expect(r.value).toBe(1);
    expect(r.detail).toContain("in 3600s");

    logs.push(sched); // rescan of the same log
    await w.poll();
    expect(sent.length).toBe(1);

    logs.push(log("CallExecuted", { id: ID, index: 0n, target: GATE, value: 0n, data: outer }, 1));
    await w.poll();
    expect(sent.map((e) => e.type)).toEqual(["governance.scheduled", "governance.executed"]);
    expect((await check.run()).ok).toBe(true);
  });

  it("drops ops the timelock reports as done or cancelled even if the log was missed", async () => {
    const { logs, w, client, setTs } = setup();
    logs.push(log("CallScheduled", { id: ID, index: 0n, target: GATE, value: 0n, data: outer, predecessor: H(0), delay: 60n }, 0));
    await w.poll();
    const check = governanceCheck(31337, client, w, () => 0);
    setTs(1n); // _DONE_TIMESTAMP
    expect((await check.run()).ok).toBe(true);
    setTs(0n); // cancelled
    expect((await check.run()).ok).toBe(true);
    setTs(50n);
    expect((await check.run()).detail).toContain("in 50s");
  });

  it("cancel emits governance.cancelled", async () => {
    const { logs, w, sent } = setup();
    logs.push(log("Cancelled", { id: ID }, 0));
    await w.poll();
    expect(sent).toEqual([{ type: "governance.cancelled", data: expect.objectContaining({ id: ID }) }]);
  });
});
