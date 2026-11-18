// Refresh the bundled canonical Stock Token snapshot from Robinhood's registry.
import { writeFileSync } from "node:fs";
import { RhjResponse, RHJ_ASSETS_URL } from "../src/rhj.ts";

const res = await fetch(RHJ_ASSETS_URL);
if (!res.ok) throw new Error(`registry HTTP ${res.status}`);
const parsed = RhjResponse.parse(await res.json());
const out = { source: RHJ_ASSETS_URL, fetchedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"), assets: parsed.assets };
writeFileSync(new URL("../data/rhj-assets.snapshot.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log(`wrote ${parsed.assets.length} assets`);
