/**
 * Reference prices for the UNDERLYING listed security (not the onchain Stock Token), from Yahoo Finance's
 * public chart endpoints. Delayed, best-effort, cached: a symbol Yahoo does not know simply has no quote
 * and the UI says so. Never invented, never used for settlement.
 */
const UA = { "user-agent": "Mozilla/5.0 (BLACKOUT reference quotes)" };
const BASE = "https://query1.finance.yahoo.com";

export type Quote = {
  symbol: string;
  price: number;
  prevClose?: number;
  changePct?: number;
  currency: string;
  exchange?: string;
  /** Daily closes over the last month, oldest first (sparkline). */
  closes: number[];
};

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };

export type Chart = {
  symbol: string;
  currency: string;
  exchange?: string;
  price: number;
  prevClose?: number;
  dayHigh?: number;
  dayLow?: number;
  high52?: number;
  low52?: number;
  volume?: number;
  candles: Candle[];
};

export const RANGES = {
  "1D": { range: "1d", interval: "5m" },
  "5D": { range: "5d", interval: "30m" },
  "1M": { range: "1mo", interval: "1d" },
  "6M": { range: "6mo", interval: "1d" },
  "1Y": { range: "1y", interval: "1d" },
  "5Y": { range: "5y", interval: "1wk" },
} as const;
export type RangeKey = keyof typeof RANGES;

type YMeta = {
  symbol: string;
  currency?: string;
  fullExchangeName?: string;
  regularMarketPrice?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  regularMarketVolume?: number;
};
type YSeries = {
  meta: YMeta;
  timestamp?: number[];
  indicators: { quote: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }> };
};

async function getJson(url: string, revalidate: number): Promise<unknown> {
  const res = await fetch(url, { headers: UA, next: { revalidate }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`quotes ${res.status}`);
  return res.json();
}

/** Batched month-of-closes quotes for the card grid. Missing symbols are simply absent from the map. */
export async function quotes(symbols: string[]): Promise<Map<string, Quote>> {
  const out = new Map<string, Quote>();
  const chunks: string[][] = [];
  for (let i = 0; i < symbols.length; i += 20) chunks.push(symbols.slice(i, i + 20));
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const j = (await getJson(
          `${BASE}/v7/finance/spark?symbols=${encodeURIComponent(chunk.join(","))}&range=1mo&interval=1d`,
          300,
        )) as { spark?: { result?: Array<{ symbol: string; response?: YSeries[] }> } };
        for (const r of j.spark?.result ?? []) {
          const s = r.response?.[0];
          const price = s?.meta.regularMarketPrice;
          if (!s || typeof price !== "number") continue;
          const closes = (s.indicators.quote[0]?.close ?? []).filter((x): x is number => typeof x === "number");
          const prev = closes.length > 1 ? closes[closes.length - 2] : undefined;
          out.set(r.symbol, {
            symbol: r.symbol,
            price,
            prevClose: prev,
            changePct: prev ? ((price - prev) / prev) * 100 : undefined,
            currency: s.meta.currency ?? "USD",
            exchange: s.meta.fullExchangeName,
            closes,
          });
        }
      } catch {
        /* chunk unavailable: those cards render "no reference quote" */
      }
    }),
  );
  return out;
}

/** OHLCV series for the detail page. Returns undefined when the source has no data for the symbol. */
export async function chart(symbol: string, key: RangeKey): Promise<Chart | undefined> {
  const { range, interval } = RANGES[key];
  try {
    const j = (await getJson(
      `${BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`,
      key === "1D" ? 60 : 600,
    )) as { chart?: { result?: YSeries[] } };
    const s = j.chart?.result?.[0];
    const price = s?.meta.regularMarketPrice;
    if (!s || typeof price !== "number") return undefined;
    const q = s.indicators.quote[0] ?? {};
    const candles: Candle[] = [];
    (s.timestamp ?? []).forEach((t, i) => {
      const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
      if (o == null || h == null || l == null || c == null) return;
      candles.push({ t, o, h, l, c, v: q.volume?.[i] ?? 0 });
    });
    const m = s.meta;
    return {
      symbol: m.symbol,
      currency: m.currency ?? "USD",
      exchange: m.fullExchangeName,
      price,
      prevClose: key === "1D" ? (m.chartPreviousClose ?? m.previousClose) : candles.at(-2)?.c,
      dayHigh: m.regularMarketDayHigh,
      dayLow: m.regularMarketDayLow,
      high52: m.fiftyTwoWeekHigh,
      low52: m.fiftyTwoWeekLow,
      volume: m.regularMarketVolume,
      candles,
    };
  } catch {
    return undefined;
  }
}
