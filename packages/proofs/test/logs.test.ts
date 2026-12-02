import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { isRangeError, LogRangeError, scanLogs } from "../src/logs";

type L = { b: bigint };
const client = (head: bigint) => ({ getBlockNumber: async () => head }) as unknown as PublicClient;

/** Fake provider: one log per block in `at`, rejects windows wider than `cap` like Alchemy's free tier. */
function provider(at: bigint[], cap: bigint) {
  const calls: [bigint, bigint][] = [];
  const fetch = async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
    calls.push([fromBlock, toBlock]);
    if (toBlock - fromBlock + 1n > cap) {
      throw new Error(`Under the Free tier plan, you can make eth_getLogs requests with up to a ${cap} block range.`);
    }
    return at.filter((b) => b >= fromBlock && b <= toBlock).map((b) => ({ b }));
  };
  return { fetch, calls };
}

describe("scanLogs", () => {
  it("splits the range into windows and keeps block order", async () => {
    const p = provider([3n, 15n, 27n], 10n);
    const logs = await scanLogs<L>({ client: client(30n), fromBlock: 1n, maxRange: 10n, fetch: p.fetch });
    expect(logs.map((l) => l.b)).toEqual([3n, 15n, 27n]);
    expect(p.calls).toEqual([
      [1n, 10n],
      [11n, 20n],
      [21n, 30n],
    ]);
  });

  it("halves the window when the provider rejects it as too wide", async () => {
    const p = provider([5n, 18n], 10n);
    const logs = await scanLogs<L>({ client: client(20n), fromBlock: 1n, maxRange: 40n, fetch: p.fetch });
    expect(logs.map((l) => l.b)).toEqual([5n, 18n]);
    expect(p.calls.every(([a, b]) => b - a + 1n <= 40n)).toBe(true);
    expect(p.calls.filter(([a, b]) => b - a + 1n <= 10n).length).toBeGreaterThan(0);
  });

  it("newest-first stops at the first hit without scanning old blocks", async () => {
    const p = provider([95n], 10n);
    const logs = await scanLogs<L>({
      client: client(100n),
      fromBlock: 1n,
      maxRange: 10n,
      newestFirst: true,
      stop: (f) => f.length > 0,
      fetch: p.fetch,
    });
    expect(logs.map((l) => l.b)).toEqual([95n]);
    expect(p.calls).toEqual([[91n, 100n]]);
  });

  it("fails fast with LogRangeError when the request budget runs out", async () => {
    const p = provider([], 10n);
    await expect(
      scanLogs<L>({ client: client(1_000n), fromBlock: 1n, maxRange: 10n, maxRequests: 5, fetch: p.fetch }),
    ).rejects.toBeInstanceOf(LogRangeError);
    expect(p.calls.length).toBe(5);
  });

  it("rethrows errors that are not range caps", async () => {
    await expect(
      scanLogs<L>({ client: client(10n), fromBlock: 1n, fetch: async () => Promise.reject(new Error("connection reset")) }),
    ).rejects.toThrow("connection reset");
    expect(isRangeError(new Error("query returned more than 10000 results"))).toBe(true);
    expect(isRangeError(new Error("query spans 200001 blocks (1 to 200001), but only 100000 are allowed"))).toBe(true);
    expect(isRangeError(new Error("ranges over 100 blocks are not supported on free plan"))).toBe(true);
    expect(isRangeError(new Error("execution reverted"))).toBe(false);
  });

  it("returns nothing when fromBlock is past the head", async () => {
    const p = provider([], 10n);
    expect(await scanLogs<L>({ client: client(5n), fromBlock: 9n, fetch: p.fetch })).toEqual([]);
    expect(p.calls).toEqual([]);
  });
});
