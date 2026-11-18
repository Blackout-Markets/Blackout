import type { Metadata } from "next";
import Link from "next/link";
import { isTradable } from "@blackout/market-data";
import { explorerAddressUrl } from "@blackout/chains";
import { MARKETS, MARKETS_FETCHED_AT, sessionLabel } from "@/lib/markets";

export const metadata: Metadata = { title: "Markets" };

export default async function MarketsPage({ searchParams }: PageProps<"/markets">) {
  const sp = await searchParams;
  const q = (typeof sp.q === "string" ? sp.q : "").trim().toUpperCase();
  const type = typeof sp.type === "string" ? sp.type : "all";
  const rows = MARKETS.filter(
    (m) =>
      (type === "all" || m.underlyingType === type) &&
      (!q || m.symbol.includes(q) || m.name.toUpperCase().includes(q)),
  );
  const etfs = MARKETS.filter((m) => m.underlyingType === "etf").length;

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-12">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="font-mono text-xs uppercase tracking-wider text-fg-3">Tokenized markets · Robinhood Chain 4663</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-tight">Markets</h1>
          <p className="mt-3 max-w-2xl text-sm text-fg-2">
            {MARKETS.length} canonical Stock Tokens ({etfs} ETFs) from Robinhood&apos;s registry, keyed by contract
            address — never by ticker alone. Snapshot {MARKETS_FETCHED_AT}. Reference prices arrive with the oracle
            service in M2.
          </p>
        </div>
        <form className="flex gap-2" action="/markets">
          <input
            name="q"
            defaultValue={q}
            placeholder="Search ticker or name"
            className="h-9 w-56 rounded-md border border-line bg-ink-900 px-3 font-mono text-xs text-fg placeholder:text-fg-3 focus:border-celadon/40 focus:outline-none"
          />
          <select
            name="type"
            defaultValue={type}
            className="h-9 rounded-md border border-line bg-ink-900 px-2 font-mono text-xs text-fg-2"
          >
            <option value="all">All</option>
            <option value="equity">Equity</option>
            <option value="etf">ETF</option>
          </select>
          <button className="h-9 rounded-md border border-line-strong px-3 font-mono text-xs text-fg hover:bg-ink-850">
            FILTER
          </button>
        </form>
      </div>

      <div className="mt-8 overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="bg-ink-900 font-mono text-[11px] uppercase tracking-wider text-fg-3">
            <tr>
              <th className="px-4 py-3">Ticker</th>
              <th className="px-4 py-3">Underlying</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Market</th>
              <th className="px-4 py-3">Extended</th>
              <th className="px-4 py-3">Overnight</th>
              <th className="px-4 py-3">Contract</th>
              <th className="px-4 py-3 text-right">Reference price</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((m) => (
              <tr key={m.tokenAddress} className="hover:bg-ink-900/60">
                <td className="px-4 py-2.5 font-mono font-medium text-fg">{m.symbol}</td>
                <td className="max-w-xs truncate px-4 py-2.5 text-fg-2">{m.name}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-fg-3">{m.underlyingType}</td>
                {(["market", "extended", "overnight"] as const).map((s) => (
                  <td key={s} className="px-4 py-2.5 font-mono text-xs">
                    <span className={isTradable(m, s) ? "text-celadon" : "text-fg-3"}>
                      {sessionLabel(m.tradingCapabilities[s]?.whole)}
                    </span>
                  </td>
                ))}
                <td className="px-4 py-2.5 font-mono text-xs">
                  <Link
                    href={explorerAddressUrl(m.chainId, m.tokenAddress) ?? "#"}
                    target="_blank"
                    rel="noreferrer"
                    className="text-fg-2 hover:text-celadon"
                  >
                    {m.tokenAddress.slice(0, 8)}…{m.tokenAddress.slice(-6)}
                  </Link>
                </td>
                <td className="px-4 py-2.5 text-right font-mono text-xs text-fg-3">— M2</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-fg-3">
                  No canonical market matches “{q}”.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}
