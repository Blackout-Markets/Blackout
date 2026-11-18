import { z } from "zod";

/** 0x-prefixed 20-byte EVM address (checksum not enforced here; normalise with viem getAddress at the edges). */
export const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 0x-prefixed 20-byte address");
export type Address = `0x${string}`;

/** 0x-prefixed 32-byte value: hashes, commitments, nullifiers, ids. */
export const Bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected 0x-prefixed 32-byte hex");
export type Bytes32 = `0x${string}`;

export const Hex = z.string().regex(/^0x([0-9a-fA-F]{2})*$/, "expected 0x-prefixed even-length hex");

/** Decimal string for token / USD amounts. Never floats for money. */
export const DecimalString = z.string().regex(/^\d+(\.\d+)?$/, "expected non-negative decimal string");

/** Unix seconds. */
export const UnixSeconds = z.number().int().nonnegative();

export const ChainId = z.union([z.literal(4663), z.literal(46630), z.literal(31337)]);
export type ChainId = z.infer<typeof ChainId>;

export const Side = z.enum(["BUY", "SELL"]);
export type Side = z.infer<typeof Side>;
