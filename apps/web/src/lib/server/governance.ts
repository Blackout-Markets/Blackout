import { describeTimelockCall, TIMELOCK_EVENTS_ABI } from "@blackout/api";
import { scanLogs } from "@blackout/proofs";
import { parseAbi, toFunctionSelector, type Address, type Hex } from "viem";
import { clientFor, receiptContracts } from "./receipts";

/**
 * Governance snapshot for the status page (M7c): who owns the BLACKOUT contracts, the timelock delay, and the
 * queue of timelocked changes. Everything is read from chain; the deployments json only supplies addresses.
 */
const GATE_ABI = parseAbi([
  "function timelock() view returns (address)",
  "function guardian() view returns (address)",
  "function factory() view returns (address)",
  "function vault() view returns (address)",
  "function proofs() view returns (address)",
]);
const OWNABLE_ABI = parseAbi(["function owner() view returns (address)", "function pendingOwner() view returns (address)"]);
const TL_ABI = parseAbi(["function getMinDelay() view returns (uint256)", "function getTimestamp(bytes32) view returns (uint256)"]);

/** Owner calls that can sit in the queue, by selector, so the UI shows names instead of 4 bytes. */
const KNOWN = [
  "setModule(address,bool)",
  "setAsset(address,bool)",
  "setCondition(address,bool)",
  "setDepositCap(address,uint256)",
  "registerProofType(bytes32,address)",
  "setProofTypeActive(bytes32,bool)",
  "transferOwnership(address)",
  "updateDelay(uint256)",
];
const NAMES = new Map(KNOWN.map((s) => [toFunctionSelector(`function ${s}`), s.slice(0, s.indexOf("("))]));

export type GovernanceOp = { id: Hex; target: Address; contract: string; call: string; readyAt: number; ready: boolean; txHash: Hex };
export type GovernanceState =
  | { deployed: false; chainId: number }
  | {
      deployed: true;
      chainId: number;
      gate: Address;
      timelock: Address;
      guardian: Address;
      minDelay: number;
      contracts: { name: string; address: Address; owner: Address; gated: boolean; pendingOwner: Address | null }[];
      queue: GovernanceOp[];
      now: number;
    };

const ZERO = "0x0000000000000000000000000000000000000000";

export async function governanceState(chainId: number): Promise<GovernanceState> {
  const c = await receiptContracts(chainId);
  const client = clientFor(chainId);
  if (!c?.gate || !c.timelock || !client) return { deployed: false, chainId };
  const gate = c.gate;
  const timelock = c.timelock;

  const [guardian, factory, vault, proofs, minDelay, block] = await Promise.all([
    client.readContract({ address: gate, abi: GATE_ABI, functionName: "guardian" }),
    client.readContract({ address: gate, abi: GATE_ABI, functionName: "factory" }),
    client.readContract({ address: gate, abi: GATE_ABI, functionName: "vault" }),
    client.readContract({ address: gate, abi: GATE_ABI, functionName: "proofs" }),
    client.readContract({ address: timelock, abi: TL_ABI, functionName: "getMinDelay" }),
    client.getBlock({ blockTag: "latest" }),
  ]);
  const named = [
    { name: "SettlementFactory", address: factory },
    { name: "ShieldedVault", address: vault },
    { name: "ProofRegistry", address: proofs },
  ];
  const contracts = await Promise.all(
    named.map(async ({ name, address }) => {
      const [owner, pending] = await Promise.all([
        client.readContract({ address, abi: OWNABLE_ABI, functionName: "owner" }),
        client.readContract({ address, abi: OWNABLE_ABI, functionName: "pendingOwner" }),
      ]);
      return { name, address, owner, gated: owner.toLowerCase() === gate.toLowerCase(), pendingOwner: pending === ZERO ? null : pending };
    }),
  );

  const logs = await scanLogs({
    client,
    fromBlock: c.fromBlock ?? 0n,
    maxRange: c.logRange,
    fetch: (range) => client.getContractEvents({ address: timelock, abi: TIMELOCK_EVENTS_ABI, eventName: "CallScheduled", ...range }),
  });
  const nameOf = new Map(named.map((n) => [n.address.toLowerCase(), n.name]));
  nameOf.set(timelock.toLowerCase(), "TimelockController");
  const now = Number(block.timestamp);
  const seen = new Set<Hex>();
  const queue: GovernanceOp[] = [];
  for (const l of logs) {
    const id = l.args.id as Hex;
    if (seen.has(id)) continue; // a batch emits one log per call under the same id
    seen.add(id);
    const ts = Number(await client.readContract({ address: timelock, abi: TL_ABI, functionName: "getTimestamp", args: [id] }));
    if (ts <= 1) continue; // 0 cancelled / never, 1 done
    const d = describeTimelockCall(l.args.target as Address, l.args.data as Hex);
    queue.push({
      id,
      target: d.target,
      contract: nameOf.get(d.target.toLowerCase()) ?? "unknown",
      call: NAMES.get(d.selector) ?? d.selector,
      readyAt: ts,
      ready: ts <= now,
      txHash: l.transactionHash as Hex,
    });
  }
  queue.sort((a, b) => a.readyAt - b.readyAt);
  return { deployed: true, chainId, gate, timelock, guardian, minDelay: Number(minDelay), contracts, queue, now };
}
