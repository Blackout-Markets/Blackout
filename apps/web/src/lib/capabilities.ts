import type { Capability } from "@blackout/schemas";

/**
 * Single source of truth for which privacy capabilities are ACTUALLY live.
 * Privacy-mode labels across the UI derive from this set (brief §3, §15: no fake privacy claims).
 * Add a capability only when its milestone is shipped and verified on testnet.
 */
export const LIVE_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>([]);

export const MILESTONES = [
  { id: "M0", name: "Foundation", status: "live" },
  { id: "M1", name: "T1 Settlement core", status: "next" },
  { id: "M2", name: "T2 Private market · Private Coordination", status: "planned" },
  { id: "M3", name: "T3 ZK shielded layer", status: "planned" },
  { id: "M4", name: "T4 Proof gates & receipts", status: "planned" },
  { id: "M5", name: "T5 Agents · MCP · SDK · API", status: "planned" },
] as const;
