import { describe, expect, it } from "vitest";
import { isStaleProofError, StaleProofError, transactWithResync, type ResyncSteps } from "../src";

/** A fake vault whose root moves `moves` times under the user before letting the tx through. */
function fake(opts: { movesWhileProving?: number; revertsOnSend?: number; sendError?: unknown }) {
  let root = 1n;
  let synced = 0n;
  let proving = opts.movesWhileProving ?? 0;
  let reverts = opts.revertsOnSend ?? 0;
  const log: string[] = [];
  const steps: ResyncSteps<bigint> = {
    sync: async () => {
      synced = root;
      log.push("sync");
    },
    build: async () => {
      const r = synced;
      if (proving-- > 0) root++; // someone else's tx lands while we prove
      log.push("prove");
      return r;
    },
    rootOf: (b) => b,
    currentRoot: async () => root,
    send: async () => {
      log.push("send");
      if (opts.sendError) throw opts.sendError;
      if (reverts-- > 0) {
        root++;
        throw new Error('The contract function "transact" reverted. Error: InvalidProof()');
      }
      return "0xabc";
    },
  };
  return { steps, log };
}

describe("transactWithResync (BO-04)", () => {
  it("sends once when nothing moves", async () => {
    const { steps, log } = fake({});
    expect(await transactWithResync(steps)).toBe("0xabc");
    expect(log).toEqual(["sync", "prove", "send"]);
  });

  it("re-proves without sending when the root moved during proving", async () => {
    const { steps, log } = fake({ movesWhileProving: 1 });
    const retries: string[] = [];
    await transactWithResync(steps, { onRetry: (_, r) => retries.push(r) });
    expect(log.filter((x) => x === "send")).toHaveLength(1);
    expect(retries).toEqual(["stale-root"]);
  });

  it("resyncs and resends after a stale-proof revert", async () => {
    const { steps, log } = fake({ revertsOnSend: 2 });
    expect(await transactWithResync(steps)).toBe("0xabc");
    expect(log.filter((x) => x === "send")).toHaveLength(3);
  });

  it("gives up after maxAttempts with StaleProofError", async () => {
    const { steps } = fake({ revertsOnSend: 10 });
    await expect(transactWithResync(steps, { maxAttempts: 2 })).rejects.toBeInstanceOf(StaleProofError);
  });

  it("does not retry other reverts", async () => {
    const err = new Error("reverted: NullifierSpent()");
    const { steps, log } = fake({ sendError: err });
    await expect(transactWithResync(steps)).rejects.toBe(err);
    expect(log.filter((x) => x === "send")).toHaveLength(1);
  });

  it("recognises stale errors by selector deep in the cause chain", () => {
    expect(isStaleProofError({ message: "x", cause: { data: "0x8c520116" } })).toBe(true);
    expect(isStaleProofError({ cause: { data: { errorName: "InvalidProof" } } })).toBe(true);
    expect(isStaleProofError(new Error("DepositAboveCap()"))).toBe(false);
  });
});
