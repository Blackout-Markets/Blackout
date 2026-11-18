import { canonicalMarkets, SNAPSHOT_FETCHED_AT } from "@blackout/market-data";

/** Canonical Stock Token universe (Robinhood registry snapshot). Server-only usage. */
export const MARKETS = canonicalMarkets();
export const MARKETS_FETCHED_AT = SNAPSHOT_FETCHED_AT;

export function sessionLabel(status?: string): string {
  if (!status) return "unknown";
  return status.replace("TRADING_STATUS_", "").toLowerCase().replaceAll("_", " ");
}
