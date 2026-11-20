import type { Metadata } from "next";
import Link from "next/link";
import { isTradable } from "@blackout/market-data";
import { MARKETS, MARKETS_FETCHED_AT } from "@/lib/markets";
import { quotes } from "@/lib/server/quotes";
import { TokenLogo } from "@/components/markets/token-logo";
import { Sparkline } from "@/components/markets/sparkline";

export const metadata: Metadata = { title: "Markets" };

const SORTS = { symbol: "A–Z", gainers: "Gainers", losers: "Losers", price: "Price" } as const;
type Sort = keyof typeof SORTS;

export default async function MarketsPage({ searchParams }: PageProps<"/markets">) {
  const sp = await searchParams;
  const q = (typeof sp.q === "string" ? sp.q : "").trim().toUpperCase();
  const type = typeof sp.type === "string" ? sp.type : "all";
  const sort: Sort = typeof sp.sort === "string" && sp.sort in SORTS ? (sp.sort as Sort) : "symbol";

  const quoteMap = await quotes(MARKETS.map((m) => m.symbol));
  const cards = MARKETS.filter(
    (m) =>
      (type === "all" || m.underlyingType === type) &&
      (!q || m.symbol.includes(q) || m.name.toUpperCase().includes(q)),
  )
    .map((m) => ({ m, quote: quoteMap.get(m.symbol) }))
    .sort((a, b) => {
      if (sort === "symbol") return a.m.symbol.localeCompare(b.m.symbol);
      const av = sort === "price" ? a.quote?.price : a.quote?.changePct;
      const bv = sort === "price" ? b.quote?.price : b.quote?.changePct;
      if (av === undefined) return 1;
      if (bv === undefined) return -1;
      return sort === "losers" ? av - bv : bv - av;
    });
  const etfs = MARKETS.filter((m) => m.underlyingType === "etf").length;
  const href = (o: Record<string, string>) =>
    `/markets?${new URLSearchParams({ ...(q && { q }), type, sort, ...o }).toString()}`;

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="font-mono text-xs uppercase tracking-wider text-fg-3">Tokenized markets · Robinhood Chain 4663</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-tight">Markets</h1>
          <p className="mt-3 max-w-2xl text-sm text-fg-2">
            {MARKETS.length} canonical Stock Tokens ({etfs} ETFs) from Robinhood&apos;s registry, keyed by contract
            address, never by ticker alone. Registry snapshot {MARKETS_FETCHED_AT}. Prices are delayed reference quotes
            for the underlying listed security, not the onchain token.
          </p>
        </div>
        <form className="flex w-full flex-wrap gap-2 sm:w-auto" action="/markets">
          <input
            name="q"
            defaultValue={q}
            placeholder="Search ticker or name"
            className="h-9 w-full min-w-0 flex-1 rounded-md sm:w-56 sm:flex-none border border-line bg-ink-900 px-3 font-mono text-xs text-fg placeholder:text-fg-3 focus:border-celadon/40 focus:outline-none"
          />
          <select name="type" defaultValue={type} className="h-9 rounded-md border border-line bg-ink-900 px-2 font-mono text-xs text-fg-2">
            <option value="all">All</option>
            <option value="equity">Equity</option>
            <option value="etf">ETF</option>
          </select>
          <input type="hidden" name="sort" value={sort} />
          <button className="h-9 rounded-md border border-line-strong px-3 font-mono text-xs text-fg hover:bg-ink-850">FILTER</button>
        </form>
      </div>

      <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <nav className="flex flex-wrap gap-1 font-mono text-[11px]" aria-label="Sort">
          {(Object.keys(SORTS) as Sort[]).map((s) => (
            <Link
              key={s}
              href={href({ sort: s })}
              className={`rounded-md border px-3 py-1.5 uppercase ${sort === s ? "border-line-strong bg-ink-850 text-fg" : "border-line text-fg-3 hover:text-fg-2"}`}
            >
              {SORTS[s]}
            </Link>
          ))}
        </nav>
        <p className="font-mono text-[11px] text-fg-3">
          {cards.length} markets · {quoteMap.size} with reference quotes
        </p>
      </div>

      <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" data-testid="market-cards">
        {cards.map(({ m, quote }) => {
          const up = (quote?.changePct ?? 0) >= 0;
          return (
            <li key={m.tokenAddress} className="min-w-0">
              <Link
                href={`/markets/${m.symbol}`}
                className="group flex h-full flex-col rounded-lg border border-line bg-ink-925 p-4 transition-colors hover:border-line-strong hover:bg-ink-900"
              >
                <div className="flex items-center gap-3">
                  <TokenLogo src={m.logoUrl ? `/api/logo/${m.tokenAddress}` : undefined} symbol={m.symbol} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 font-mono text-sm font-semibold text-fg">
                      {m.symbol}
                      {m.underlyingType === "etf" && (
                        <span className="rounded border border-line px-1 py-px text-[9px] font-normal text-fg-3">ETF</span>
                      )}
                    </p>
                    <p className="truncate text-xs text-fg-3">{m.name}</p>
                  </div>
                </div>
                <div className="mt-4 flex items-end justify-between gap-2">
                  {quote ? (
                    <div>
                      <p className="font-mono text-lg text-fg">
                        {quote.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </p>
                      {quote.changePct !== undefined && (
                        <p className={`font-mono text-xs ${up ? "text-celadon" : "text-danger"}`}>
                          {up ? "+" : ""}
                          {quote.changePct.toFixed(2)}%
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="font-mono text-[11px] text-fg-3">no reference quote</p>
                  )}
                  {quote && <Sparkline values={quote.closes} up={up} />}
                </div>
                <div className="mt-4 flex items-center justify-between border-t border-line pt-3 font-mono text-[10px] uppercase text-fg-3">
                  <span className="flex gap-1.5">
                    {(["market", "extended", "overnight"] as const).map((s) => (
                      <span key={s} className={isTradable(m, s) ? "text-celadon" : "text-fg-3/60"} title={`${s} session`}>
                        {s.slice(0, 3)}
                      </span>
                    ))}
                  </span>
                  <span className="group-hover:text-fg-2">
                    {m.tokenAddress.slice(0, 6)}…{m.tokenAddress.slice(-4)}
                  </span>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
      {cards.length === 0 && <p className="mt-16 text-center text-sm text-fg-3">No canonical market matches “{q}”.</p>}
    </main>
  );
}
