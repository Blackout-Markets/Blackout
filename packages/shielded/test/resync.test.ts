import { describe, expect, it } from "vitest";
import { isStaleProofError, StaleProofError, transactWithResync, type ResyncSteps } from "../src";

const WINDOW = 64n; // ShieldedVault.ROOT_HISTORY_SIZE

/** A fake vault with a root history window; other users' txs advance the root while we prove or send. */
function fake(opts: { movesWhileProving?: bigint[]; revertsOnSend?: number; sendError?: unknown }) {
  let root = 1n;
  let synced = 0n;
  const proving = [...(opts.movesWhileProving ?? [])];
  let reverts = opts.revertsOnSend ?? 0;
  const log: string[] = [];
  const steps: ResyncSteps<bigint> = {
    sync: async () => {
      synced = root;
      log.push("sync");
    },
    build: async () => {
      const r = synced;
      root += proving.shift() ?? 0n; // other txs land while we prove
      log.push("prove");
      return r;
    },
    rootOf: (b) => b,
    isKnownRoot: async (r) => r <= root && root - r < WINDOW,
    send: async () => {
      log.push("send");
      if (opts.sendError) throw opts.sendError;
      if (reverts-- > 0) {
        root += WINDOW;
        throw new Error('The contract function "transact" reverted. Error: UnknownRoot()');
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

  it("does not re-prove when other txs land but the root is still in the window", async () => {
    const { steps, log } = fake({ movesWhileProving: [WINDOW - 1n] });
    expect(await transactWithResync(steps)).toBe("0xabc");
    expect(log).toEqual(["sync", "prove", "send"]);
  });

  it("re-proves without sending when the root left the window during proving", async () => {
    const { steps, log } = fake({ movesWhileProving: [WINDOW] });
    const retries: string[] = [];
    await transactWithResync(steps, { onRetry: (_, r) => retries.push(r) });
    expect(log.filter((x) => x === "send")).toHaveLength(1);
    expect(retries).toEqual(["stale-root"]);
  });

  it("resyncs and resends after an UnknownRoot revert", async () => {
    const { steps, log } = fake({ revertsOnSend: 2 });
    expect(await transactWithResync(steps)).toBe("0xabc");
    expect(log.filter((x) => x === "send")).toHaveLength(3);
  });

  it("gives up after maxAttempts with StaleProofError", async () => {
    const { steps } = fake({ revertsOnSend: 10 });
    await expect(transactWithResync(steps, { maxAttempts: 2 })).rejects.toBeInstanceOf(StaleProofError);
  });

  it("does not retry other reverts, including InvalidProof", async () => {
    for (const msg of ["reverted: NullifierSpent()", "reverted: InvalidProof()"]) {
      const err = new Error(msg);
      const { steps, log } = fake({ sendError: err });
      await expect(transactWithResync(steps)).rejects.toBe(err);
      expect(log.filter((x) => x === "send")).toHaveLength(1);
    }
  });

  it("recognises UnknownRoot by selector deep in the cause chain", () => {
    expect(isStaleProofError({ message: "x", cause: { data: "0x8c520116" } })).toBe(true);
    expect(isStaleProofError({ cause: { data: { errorName: "UnknownRoot" } } })).toBe(true);
    expect(isStaleProofError(new Error("InvalidProof()"))).toBe(false);
  });
});
