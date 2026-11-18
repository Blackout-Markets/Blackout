import type { Market as M } from "@blackout/schemas";
export type Market = M;

/** Lowercase-normalised address typed as 0x-string (checksumming happens in UI via viem). */
export function getAddressLower(a: string): `0x${string}` {
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`invalid address: ${a}`);
  return a.toLowerCase() as `0x${string}`;
}
