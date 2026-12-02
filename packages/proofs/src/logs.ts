import type { PublicClient } from "viem";

/**
 * Providers cap eth_getLogs by block range (Alchemy free tier: 10 blocks; others 500..10k) and reject
 * the whole request when it is exceeded. `scanLogs` splits [fromBlock, toBlock] into windows of
 * `maxRange` blocks and concatenates results in order. When a provider rejects a window as too wide,
 * the window is halved and retried, so a too-large default still converges (down to 1 block).
 *
 * Use `newestFirst` to stop early once `stop(logs)` is satisfied (e.g. "found the receipt").
 */
export type ScanOpts<L> = {
  client: PublicClient;
  fromBlock: bigint;
  toBlock?: bigint;
  /** Blocks per request. Default 10 000; set lower for capped providers (BLACKOUT_LOG_RANGE in the web app). */
  maxRange?: bigint;
  /** Scan from the head backwards and stop when `stop` returns true. */
  newestFirst?: boolean;
  stop?: (logs: L[]) => boolean;
  /** Upper bound on requests, so a huge range on a 10-block provider fails fast instead of hanging. */
  maxRequests?: number;
  fetch: (range: { fromBlock: bigint; toBlock: bigint }) => Promise<L[]>;
};

export class LogRangeError extends Error {
  constructor(
    message: string,
    readonly scanned: { fromBlock: bigint; toBlock: bigint },
  ) {
    super(message);
  }
}

const RANGE_HINT = /block range|range (is )?too (large|wide)|limit(ed)? to|up to a \d+ block|exceed|too many (results|logs)|query returned more than|query spans \d+ blocks|ranges? over \d+ blocks/i;

export function isRangeError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.message} ${(e as { details?: string }).details ?? ""}` : String(e);
  return RANGE_HINT.test(msg);
}

export async function scanLogs<L>(o: ScanOpts<L>): Promise<L[]> {
  const head = o.toBlock ?? (await o.client.getBlockNumber({ cacheTime: 0 }));
  if (head < o.fromBlock) return [];
  let range = o.maxRange && o.maxRange > 0n ? o.maxRange : 10_000n;
  const budget = o.maxRequests ?? 2_000;
  let requests = 0;
  const out: L[] = [];
  let lo = o.fromBlock;
  let hi = head;

  while (lo <= hi) {
    const from = o.newestFirst ? (hi - range + 1n > lo ? hi - range + 1n : lo) : lo;
    const to = o.newestFirst ? hi : lo + range - 1n < hi ? lo + range - 1n : hi;
    if (++requests > budget) {
      throw new LogRangeError(
        `log scan stopped after ${budget} requests (${range}-block windows); use an RPC without a tight eth_getLogs range cap`,
        o.newestFirst ? { fromBlock: to + 1n, toBlock: head } : { fromBlock: o.fromBlock, toBlock: from - 1n },
      );
    }
    let logs: L[];
    try {
      logs = await o.fetch({ fromBlock: from, toBlock: to });
    } catch (e) {
      if (isRangeError(e) && range > 1n) {
        range = range / 2n > 0n ? range / 2n : 1n;
        continue;
      }
      throw e;
    }
    if (o.newestFirst) {
      out.unshift(...logs);
      hi = from - 1n;
    } else {
      out.push(...logs);
      lo = to + 1n;
    }
    if (o.stop?.(out)) break;
  }
  return out;
}
