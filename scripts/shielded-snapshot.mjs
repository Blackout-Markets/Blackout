#!/usr/bin/env node
// Writes contracts/deployments/shielded-snapshot-<chainId>.json: every NewCommitment / NewNullifier of the
// ShieldedVault up to a block, read from a running BLACKOUT /api/shielded endpoint (which reads them from chain).
// The web route seeds its cache from this file, so a cold start only scans blocks after `to`.
// Usage: node scripts/shielded-snapshot.mjs [baseUrl=https://blackoutmarkets.xyz] [chainId=4663]
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const base = (process.argv[2] ?? "https://blackoutmarkets.xyz").replace(/\/$/, "");
const chainId = Number(process.argv[3] ?? 4663);
const res = await fetch(`${base}/api/shielded?chainId=${chainId}`, { signal: AbortSignal.timeout(120_000) });
if (!res.ok) throw new Error(`${base} answered ${res.status}`);
const d = await res.json();
if (d.chainId !== chainId || !Number.isInteger(d.head) || !Array.isArray(d.commitments) || !Array.isArray(d.nullifiers))
  throw new Error("unexpected response shape");
// leaves must be contiguous from 0, or the merkle tree rebuilt from the snapshot would be wrong
d.commitments.forEach((c, i) => {
  if (c.index !== i) throw new Error(`commitment index gap at ${i}`);
});
const out = { chainId, vault: d.vault, to: d.head, commitments: d.commitments, nullifiers: d.nullifiers };
const file = resolve(dirname(fileURLToPath(import.meta.url)), `../contracts/deployments/shielded-snapshot-${chainId}.json`);
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log(`${file}: block ${out.to}, ${out.commitments.length} commitments, ${out.nullifiers.length} nullifiers`);
