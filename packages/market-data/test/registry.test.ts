import { describe, expect, it } from "vitest";
import { Market } from "@blackout/schemas";
import { canonicalMarkets, findBySymbol, isTradable } from "../src";

const markets = canonicalMarkets();

describe("canonical registry snapshot", () => {
  it("has markets and every one passes the Market schema", () => {
    expect(markets.length).toBeGreaterThan(100);
    for (const m of markets) expect(Market.safeParse(m).success).toBe(true);
  });
  it("resolves NVDA to the canonical address, 18 decimals", () => {
    const n = findBySymbol(markets, 4663, "NVDA");
    expect(n?.tokenAddress).toBe("0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec");
    expect(n?.decimals).toBe(18);
  });
  it("addresses are unique", () => {
    expect(new Set(markets.map((m) => m.tokenAddress)).size).toBe(markets.length);
  });
  it("unknown session state is not tradable", () => {
    const m = { ...markets[0]!, tradingCapabilities: {} };
    expect(isTradable(m, "overnight")).toBe(false);
  });
  it("classifies SPY as etf", () => expect(findBySymbol(markets, 4663, "SPY")?.underlyingType).toBe("etf"));
  it.each(["QQQ", "BND", "SGOV", "USO", "GLD", "XLK"])("classifies %s as etf", (s) =>
    expect(findBySymbol(markets, 4663, s)?.underlyingType).toBe("etf"),
  );
  it.each(["NVDA", "JPM", "BULL", "SKHY", "AAPL"])("classifies %s as equity", (s) =>
    expect(findBySymbol(markets, 4663, s)?.underlyingType).toBe("equity"),
  );
});
