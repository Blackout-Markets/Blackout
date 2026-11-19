"use client";

import { useQuery } from "@tanstack/react-query";
import type { GovernanceState } from "@/lib/server/governance";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const dur = (s: number) => (s >= 86400 ? `${(s / 86400).toFixed(1)}d` : s >= 3600 ? `${(s / 3600).toFixed(1)}h` : `${s}s`);

/** Live governance view: owners, delay, queued timelocked changes (all read from chain by /api/governance). */
export function GovernancePanel({ chainId }: { chainId: number }) {
  const { data, error, isPending } = useQuery({
    queryKey: ["governance", chainId],
    queryFn: async () => {
      const res = await fetch(`/api/governance?chainId=${chainId}`);
      const json = (await res.json()) as GovernanceState | { error: string };
      if ("error" in json) throw new Error(json.error);
      return json;
    },
    refetchInterval: 10_000,
    retry: false,
  });

  if (isPending) return <p className="px-5 py-4 font-mono text-xs text-fg-3">reading chain {chainId}…</p>;
  if (error) return <p className="px-5 py-4 font-mono text-xs text-signal">chain {chainId}: {error.message}</p>;
  if (!data.deployed)
    return <p className="px-5 py-4 font-mono text-xs text-fg-3">chain {chainId}: no AdminGate/timelock deployed</p>;

  return (
    <div className="px-5 py-4 text-sm" data-testid={`gov-${chainId}`}>
      <p className="font-mono text-xs text-fg-3">
        CHAIN {chainId} · gate {short(data.gate)} · timelock {short(data.timelock)} · delay {dur(data.minDelay)} · guardian{" "}
        {short(data.guardian)}
      </p>
      <ul className="mt-3 grid gap-2 md:grid-cols-3">
        {data.contracts.map((c) => (
          <li key={c.address} className="rounded border border-line bg-ink-900 px-3 py-2">
            <p>{c.name}</p>
            <p className={"font-mono text-xs " + (c.gated && !c.pendingOwner ? "text-celadon" : "text-signal")}>
              {c.gated ? "owned by gate" : `owner ${short(c.owner)}`}
              {c.pendingOwner ? ` · pending ${short(c.pendingOwner)}` : ""}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-4 font-mono text-xs uppercase tracking-wider text-fg-3">Queued changes ({data.queue.length})</p>
      {data.queue.length === 0 ? (
        <p className="mt-1 text-fg-2">Nothing queued. Any loosening change appears here for the full delay before it can run.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line rounded border border-line">
          {data.queue.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <span className="font-mono">{o.call}</span>
              <span className="text-fg-2">on {o.contract}</span>
              <span className={"ml-auto font-mono text-xs " + (o.ready ? "text-signal" : "text-fg-3")}>
                {o.ready ? "READY to execute" : `ready in ${dur(o.readyAt - data.now)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
