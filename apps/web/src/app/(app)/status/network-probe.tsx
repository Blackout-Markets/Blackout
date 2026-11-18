"use client";

import { useQuery } from "@tanstack/react-query";
import { chainById, rpcUrlsFor, type SupportedChainId } from "@blackout/chains";
import { rpcOverride } from "@/lib/wagmi";

type ProbeResult = { url: string; block: bigint; ms: number };

/** Tries each RPC in order (env override → official → public fallback); reports the first that answers. */
async function probe(urls: string[]): Promise<ProbeResult> {
  const errors: string[] = [];
  for (const url of urls) {
    const t0 = performance.now();
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
        signal: AbortSignal.timeout(6_000),
      });
      const json = (await res.json()) as { result?: string; error?: { message: string } };
      if (!json.result) throw new Error(json.error?.message ?? `HTTP ${res.status}`);
      return { url, block: BigInt(json.result), ms: Math.round(performance.now() - t0) };
    } catch (e) {
      errors.push(`${new URL(url).host}: ${(e as Error).message}`);
    }
  }
  throw new Error(errors.join("; "));
}

/** Live RPC probe from the visitor's browser (real reachability, never a hard-coded "online"). */
export function NetworkProbe({ chainId }: { chainId: SupportedChainId }) {
  const chain = chainById(chainId)!;
  const urls = rpcUrlsFor(chain, rpcOverride(chainId));
  const { data, error, isPending } = useQuery({
    queryKey: ["rpc-probe", chainId, urls],
    queryFn: () => probe(urls),
    refetchInterval: 6_000,
    retry: false,
  });

  if (isPending) return <p className="mt-3 font-mono text-xs text-fg-3">probing RPC…</p>;
  if (error && !data)
    return (
      <div className="mt-3 space-y-1">
        <p className="font-mono text-xs text-warn" title={error.message}>
          RPC unreachable from this browser
        </p>
        <p className="text-xs text-fg-3">
          Usually local DNS filtering of *.robinhood.com. Use a public resolver (1.1.1.1 / browser secure DNS) or set
          NEXT_PUBLIC_RPC_{chainId === 4663 ? "MAINNET" : "TESTNET"}.
        </p>
      </div>
    );
  return (
    <p className="mt-3 flex flex-wrap items-center gap-2 font-mono text-xs text-celadon">
      <span className="size-1.5 rounded-full bg-celadon pulse-signal" />
      block {data!.block.toString()}
      <span className="text-fg-3">
        · {new URL(data!.url).host} · {data!.ms}ms
      </span>
    </p>
  );
}
