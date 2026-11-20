import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { findBySymbol, isTradable } from "@blackout/market-data";
import { explorerAddressUrl } from "@blackout/chains";
import { MARKETS, sessionLabel } from "@/lib/markets";
import { chart, RANGES, type RangeKey } from "@/lib/server/quotes";
import { TokenLogo } from "@/components/markets/token-logo";
import { PriceChart } from "@/components/markets/price-chart";

export async function generateMetadata({ params }: PageProps<"/markets/[symbol]">): Promise<Metadata> {
  const { symbol } = await params;
  return { title: `${symbol.toUpperCase()} · Markets` };
}

const fmt = (n?: number) => (n === undefined ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export default async function MarketDetail({ params, searchParams }: PageProps<"/markets/[symbol]">) {
  const { symbol } = await params;
  const sp = await searchParams;
  const m = findBySymbol(MARKETS, 4663, symbol);
  if (!m) notFound();
  const range: RangeKey = typeof sp.range === "string" && sp.range in RANGES ? (sp.range as RangeKey) : "6M";
  const c = await chart(m.symbol, range);
  const change = c?.prevClose ? c.price - c.prevClose : undefined;
  const pct = change !== undefined && c?.prevClose ? (change / c.prevClose) * 100 : undefined;
  const up = (change ?? 0) >= 0;
  const explorer = explorerAddressUrl(m.chainId, m.tokenAddress);

  const stats: Array<[string, string]> = c
    ? [
        ["Day range", `${fmt(c.dayLow)} – ${fmt(c.dayHigh)}`],
        ["52-week range", `${fmt(c.low52)} – ${fmt(c.high52)}`],
        ["Volume", c.volume?.toLocaleString("en-US") ?? "—"],
        ["Exchange", c.exchange ?? "—"],
      ]
    : [];

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <Link href="/markets" className="font-mono text-xs text-fg-3 hover:text-fg-2">
        ← All markets
      </Link>

      <div className="mt-6 flex flex-wrap items-end justify-between gap-6">
        <div className="flex items-center gap-4">
          <TokenLogo src={m.logoUrl ? `/api/logo/${m.tokenAddress}` : undefined} symbol={m.symbol} size={56} />
          <div>
            <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight">
              {m.symbol}
              <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] font-normal uppercase text-fg-3">
                {m.underlyingType}
              </span>
            </h1>
            <p className="mt-1 text-sm text-fg-2">{m.name}</p>
          </div>
        </div>
        {c && (
          <div className="sm:text-right" data-testid="quote">
            <p className="font-mono text-3xl text-fg">
              {fmt(c.price)} <span className="text-sm text-fg-3">{c.currency}</span>
            </p>
            {change !== undefined && (
              <p className={`font-mono text-sm ${up ? "text-celadon" : "text-danger"}`}>
                {up ? "+" : ""}
                {fmt(change)} ({up ? "+" : ""}
                {pct?.toFixed(2)}%) <span className="text-fg-3">{range === "1D" ? "today" : "last bar"}</span>
              </p>
            )}
          </div>
        )}
      </div>

      <section className="mt-8 rounded-lg border border-line bg-ink-925 p-3 sm:p-5">
        <div className="mb-4 flex gap-1 font-mono text-[11px]">
          {(Object.keys(RANGES) as RangeKey[]).map((r) => (
            <Link
              key={r}
              href={`/markets/${m.symbol}?range=${r}`}
              scroll={false}
              className={`flex min-h-8 flex-1 items-center justify-center rounded px-2.5 py-1 sm:min-h-0 sm:flex-none ${r === range ? "bg-ink-800 text-fg" : "text-fg-3 hover:text-fg-2"}`}
            >
              {r}
            </Link>
          ))}
        </div>
        {c && c.candles.length > 1 ? (
          <PriceChart candles={c.candles} currency={c.currency} intraday={range === "1D" || range === "5D"} />
        ) : (
          <p className="py-24 text-center font-mono text-xs text-fg-3">
            No reference price data for {m.symbol} from the quote source. The token itself is still listed in the canonical
            registry.
          </p>
        )}
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_1fr]">
        {stats.length > 0 && (
          <section className="rounded-lg border border-line bg-ink-925 p-5">
            <p className="label">Reference quote · underlying</p>
            <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4">
              {stats.map(([k, v]) => (
                <div key={k}>
                  <dt className="font-mono text-[11px] text-fg-3">{k}</dt>
                  <dd className="mt-1 font-mono text-sm text-fg">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-5 text-xs leading-relaxed text-fg-3">
              Delayed quote for the listed security via Yahoo Finance. It is context only: BLACKOUT never settles against it,
              and the onchain Stock Token can trade at a different price.
            </p>
          </section>
        )}
        <section className="rounded-lg border border-line bg-ink-925 p-5">
          <p className="label">Stock Token · Robinhood Chain {m.chainId}</p>
          <dl className="mt-4 space-y-3 font-mono text-xs">
            <div className="flex justify-between gap-4">
              <dt className="text-fg-3">Contract</dt>
              <dd className="break-all text-right">
                {explorer ? (
                  <a href={explorer} target="_blank" rel="noreferrer" className="text-fg-2 hover:text-celadon">
                    {m.tokenAddress}
                  </a>
                ) : (
                  m.tokenAddress
                )}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-fg-3">Decimals</dt>
              <dd className="text-fg-2">{m.decimals}</dd>
            </div>
            {m.uiMultiplier && (
              <div className="flex justify-between gap-4">
                <dt className="text-fg-3">Multiplier</dt>
                <dd className="text-fg-2">{Number(m.uiMultiplier).toFixed(6)}</dd>
              </div>
            )}
            {m.isin && (
              <div className="flex justify-between gap-4">
                <dt className="text-fg-3">ISIN</dt>
                <dd className="text-fg-2">{m.isin}</dd>
              </div>
            )}
            {(["market", "extended", "overnight"] as const).map((s) => (
              <div key={s} className="flex justify-between gap-4">
                <dt className="capitalize text-fg-3">{s} session</dt>
                <dd className={isTradable(m, s) ? "text-celadon" : "text-fg-3"}>{sessionLabel(m.tradingCapabilities[s]?.whole)}</dd>
              </div>
            ))}
          </dl>
          <Link
            href="/trade"
            className="mt-6 inline-flex h-9 items-center rounded-md bg-paper px-4 font-mono text-xs font-medium text-ink-950 hover:bg-signal-deep"
          >
            Settle {m.symbol} privately →
          </Link>
        </section>
      </div>
    </main>
  );
}
