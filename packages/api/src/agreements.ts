import { AGREEMENT_ENGINE_ABI, idToBytes32 } from "@blackout/proofs";
import { encodeAbiParameters, encodeFunctionData, erc20Abi, getAddress, isAddress, keccak256, parseAbi, type Address, type Hex, type PublicClient } from "viem";

/**
 * Programmable agreements (AgreementEngine) as one-call templates. A template compiles to the exact
 * `AgreementEngine.Agreement` struct; the server never signs, it returns the struct, its terms hash and the unsigned
 * approve + create calls. Conditions are the deployed, factory-allowlisted modules only.
 */

export type AgreementContracts = {
  engine: Address;
  factory: Address;
  registry?: Address;
  time?: Address;
  deadline?: Address;
  settlement?: Address;
  attestation?: Address;
  composite?: Address;
  objection?: Address;
  priceTrigger?: Address;
  /** ZkPassProofCondition: gated on a valid zkPass / zkTLS receipt for the subject wallet. */
  zkpass?: Address;
};

/** Human condition tree. The top-level list is AND (engine semantics); nest with all / any / threshold. */
export type ConditionSpec =
  | { type: "time_after"; at: number }
  | { type: "before"; at: number }
  | { type: "attest"; by: Address }
  | { type: "deal_settled"; settlementId: Hex }
  | { type: "unless"; by: Address; notBefore: number }
  | { type: "price"; feed: Address; direction: "above" | "below"; threshold: string; maxAge: number; notBefore: number }
  | { type: "zkpass"; schemaId: string; subject: Address; maxAge: number }
  | { type: "all" | "any"; of: ConditionSpec[] }
  | { type: "threshold"; k: number; of: ConditionSpec[] };

export type AgreementStruct = { payer: Address; payee: Address; asset: Address; amount: string; deadline: number; salt: Hex; conditions: { module: Address; params: Hex }[] };

export type TemplateParam = { name: string; type: "address" | "address[]" | "uint" | "unix" | "bytes32"; about: string };
export type Template = {
  id: string;
  title: string;
  about: string;
  params: TemplateParam[];
  /** Condition modules the template compiles to; it is offered only where all are deployed. */
  needs: (keyof AgreementContracts)[];
  build: (p: Record<string, unknown>) => ConditionSpec[];
};

const addr = (v: unknown, name: string): Address => {
  if (typeof v !== "string" || !isAddress(v)) throw new AgreementError(`${name} must be an address`);
  return getAddress(v);
};
const unix = (v: unknown, name: string): number => {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) throw new AgreementError(`${name} must be a unix time in seconds`);
  return n;
};

export class AgreementError extends Error {}

export const TEMPLATES: Template[] = [
  {
    id: "arbiter_escrow",
    needs: ["attestation"],
    title: "Arbiter escrow",
    about: "Pay the payee when a named arbiter confirms. Refund to the payer after the deadline if the arbiter never does.",
    params: [{ name: "arbiter", type: "address", about: "wallet that confirms" }],
    build: (p) => [{ type: "attest", by: addr(p.arbiter, "arbiter") }],
  },
  {
    id: "delivery_vs_payment",
    needs: ["attestation"],
    title: "Delivery vs payment",
    about: "The payer locks payment; it is released when the payer confirms delivery. Unconfirmed by the deadline: refund.",
    params: [],
    build: (p) => [{ type: "attest", by: addr(p.payer, "payer") }],
  },
  {
    id: "milestone",
    needs: ["time", "attestation"],
    title: "Milestone",
    about: "Release after a date AND once an attestor confirms the milestone.",
    params: [
      { name: "attestor", type: "address", about: "who confirms the milestone" },
      { name: "notBefore", type: "unix", about: "earliest release time" },
    ],
    build: (p) => [
      { type: "time_after", at: unix(p.notBefore, "notBefore") },
      { type: "attest", by: addr(p.attestor, "attestor") },
    ],
  },
  {
    id: "panel",
    needs: ["composite", "attestation"],
    title: "Arbiter panel (k of n)",
    about: "Release once k of n arbiters confirm. Up to 8 arbiters.",
    params: [
      { name: "arbiters", type: "address[]", about: "2 to 8 wallets" },
      { name: "k", type: "uint", about: "confirmations needed" },
    ],
    build: (p) => {
      const list = Array.isArray(p.arbiters) ? p.arbiters.map((a, i) => addr(a, `arbiters[${i}]`)) : [];
      if (list.length < 2 || list.length > 8 || new Set(list).size !== list.length) throw new AgreementError("arbiters must be 2 to 8 distinct addresses");
      const k = Number(p.k);
      if (!Number.isInteger(k) || k < 1 || k > list.length) throw new AgreementError(`k must be 1..${list.length}`);
      return [{ type: "threshold", k, of: list.map((by) => ({ type: "attest" as const, by })) }];
    },
  },
  {
    id: "payer_or_arbiter",
    needs: ["composite", "attestation"],
    title: "Payer or arbiter releases",
    about: "Either the payer or a named arbiter can release. Useful when the payer may be unavailable.",
    params: [{ name: "arbiter", type: "address", about: "fallback releaser" }],
    build: (p) => [{ type: "any", of: [{ type: "attest", by: addr(p.payer, "payer") }, { type: "attest", by: addr(p.arbiter, "arbiter") }] }],
  },
  {
    id: "after_deal",
    needs: ["settlement"],
    title: "After another deal settles",
    about: "Release once another BLACKOUT settlement (escrow trade or agreement) has settled. Chains deals.",
    params: [{ name: "settlementId", type: "bytes32", about: "upstream settlement id" }],
    build: (p) => {
      if (typeof p.settlementId !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(p.settlementId)) throw new AgreementError("settlementId must be bytes32");
      return [{ type: "deal_settled", settlementId: p.settlementId as Hex }];
    },
  },
  {
    id: "time_lock",
    needs: ["time"],
    title: "Time lock",
    about: "Release to the payee at a date, no confirmation needed (a cliff). Anyone can trigger it.",
    params: [{ name: "unlockAt", type: "unix", about: "release time" }],
    build: (p) => [{ type: "time_after", at: unix(p.unlockAt, "unlockAt") }],
  },
  {
    id: "performance_bond",
    needs: ["time", "attestation"],
    title: "Performance bond",
    about:
      "The payer posts a bond for work it owes the payee. If a named arbiter confirms a default after the due date, the bond goes to the payee; otherwise it returns to the payer after the deadline (the end of the claim period).",
    params: [
      { name: "arbiter", type: "address", about: "who may confirm a default" },
      { name: "dueAt", type: "unix", about: "when the work is due; no claim before this" },
    ],
    build: (p) => {
      const dueAt = unix(p.dueAt, "dueAt");
      if (typeof p.deadline === "number" && dueAt >= p.deadline) throw new AgreementError("dueAt must be before the deadline (the claim period ends at the deadline)");
      const arbiter = addr(p.arbiter, "arbiter");
      if (arbiter === p.payer) throw new AgreementError("the arbiter must not be the bonded payer");
      return [
        { type: "time_after", at: dueAt },
        { type: "attest", by: arbiter },
      ];
    },
  },
  {
    id: "optimistic",
    needs: ["objection"],
    title: "Optimistic (unless objected)",
    about: "Release after a challenge window unless a named objector objects inside it. An objection sends the funds back to the payer at the deadline.",
    params: [
      { name: "objector", type: "address", about: "who may object (often the payer)" },
      { name: "windowEnds", type: "unix", about: "end of the challenge window" },
    ],
    build: (p) => [{ type: "unless", by: addr(p.objector, "objector"), notBefore: unix(p.windowEnds, "windowEnds") }],
  },
  {
    id: "price_trigger",
    needs: ["priceTrigger"],
    title: "Price trigger",
    about: "Release once a named Chainlink-style feed reports a price at or beyond a threshold after creation. Not reached by the deadline: refund.",
    params: [
      { name: "feed", type: "address", about: "price feed (AggregatorV3: latestRoundData / getRoundData)" },
      { name: "direction", type: "uint", about: "0 = rises to (>=), 1 = falls to (<=)" },
      { name: "threshold", type: "uint", about: "price in the feed's decimals" },
      { name: "maxAge", type: "uint", about: "max round age in seconds (default 3600)" },
    ],
    build: (p) => {
      const d = Number(p.direction ?? 0);
      if (d !== 0 && d !== 1) throw new AgreementError("direction must be 0 (rises to) or 1 (falls to)");
      const t = String(p.threshold ?? "");
      if (!/^[1-9][0-9]{0,40}$/.test(t)) throw new AgreementError("threshold must be a positive integer in the feed's decimals");
      const maxAge = Number(p.maxAge ?? 3600);
      if (!Number.isInteger(maxAge) || maxAge < 60 || maxAge > 7 * 86400) throw new AgreementError("maxAge must be 60..604800 seconds");
      return [{ type: "price", feed: addr(p.feed, "feed"), direction: d === 0 ? "above" : "below", threshold: t, maxAge, notBefore: unix(p.createdAt, "createdAt") }];
    },
  },
];

/** Templates usable with these deployed contracts. */
export const availableTemplates = (c: AgreementContracts) => TEMPLATES.filter((t) => t.needs.every((k) => !!c[k]));

const NODE = [{ type: "uint8" }, { type: "uint8" }, { type: "tuple[]", components: [{ name: "module", type: "address" }, { name: "params", type: "bytes" }] }] as const;
const OP = { all: 0, any: 1, threshold: 2 } as const;

function need(c: AgreementContracts, k: keyof AgreementContracts, what: string): Address {
  const a = c[k];
  if (!a) throw new AgreementError(`${what} is not deployed on this chain`);
  return a;
}

/** One spec -> (module, params), recursing into CompositeCondition nodes. */
export function compileCondition(s: ConditionSpec, c: AgreementContracts, depth = 1): { module: Address; params: Hex } {
  switch (s.type) {
    case "time_after":
      return { module: need(c, "time", "TimeCondition"), params: encodeAbiParameters([{ type: "uint64" }], [BigInt(s.at)]) };
    case "before":
      return { module: need(c, "deadline", "DeadlineCondition"), params: encodeAbiParameters([{ type: "uint64" }], [BigInt(s.at)]) };
    case "attest":
      return { module: need(c, "attestation", "AttestationCondition"), params: encodeAbiParameters([{ type: "address" }], [s.by]) };
    case "deal_settled":
      return { module: need(c, "settlement", "SettlementCondition"), params: encodeAbiParameters([{ type: "bytes32" }], [s.settlementId]) };
    case "unless":
      return { module: need(c, "objection", "ObjectionCondition"), params: encodeAbiParameters([{ type: "address" }, { type: "uint64" }], [s.by, BigInt(s.notBefore)]) };
    case "price":
      return {
        module: need(c, "priceTrigger", "PriceTriggerCondition"),
        params: encodeAbiParameters(
          [{ type: "address" }, { type: "uint8" }, { type: "int256" }, { type: "uint32" }, { type: "uint64" }],
          [s.feed, s.direction === "above" ? 0 : 1, BigInt(s.threshold), s.maxAge, BigInt(s.notBefore)],
        ),
      };
    case "zkpass": {
      if (typeof s.schemaId !== "string" || s.schemaId.length === 0 || s.schemaId.length > 32) throw new AgreementError("zkPass schemaId must be 1..32 ASCII chars");
      const subject = addr(s.subject, "zkPass subject");
      const maxAge = Number(s.maxAge);
      if (!Number.isInteger(maxAge) || maxAge < 0 || maxAge > 30 * 86400) throw new AgreementError("zkPass maxAge must be 0..2592000 seconds");
      let schemaId: Hex;
      try {
        schemaId = idToBytes32(s.schemaId);
      } catch {
        throw new AgreementError("zkPass schemaId must be 1..32 ASCII chars");
      }
      return { module: need(c, "zkpass", "ZkPassProofCondition"), params: encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint64" }], [schemaId, subject, BigInt(maxAge)]) };
    }
    default: {
      if (depth > 4) throw new AgreementError("conditions nest at most 4 levels");
      if (!s.of.length || s.of.length > 8) throw new AgreementError("a group needs 1 to 8 conditions");
      const k = s.type === "threshold" ? s.k : 0;
      if (s.type === "threshold" && (k < 1 || k > s.of.length)) throw new AgreementError("threshold k out of range");
      const kids = s.of.map((x) => compileCondition(x, c, depth + 1));
      return { module: need(c, "composite", "CompositeCondition"), params: encodeAbiParameters(NODE, [OP[s.type], k, kids]) };
    }
  }
}

const AGREEMENT_TUPLE = [
  {
    type: "tuple",
    components: [
      { name: "payer", type: "address" },
      { name: "payee", type: "address" },
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "deadline", type: "uint64" },
      { name: "salt", type: "bytes32" },
      { name: "conditions", type: "tuple[]", components: [{ name: "module", type: "address" }, { name: "params", type: "bytes" }] },
    ],
  },
] as const;

export function agreementTuple(a: AgreementStruct) {
  return { ...a, amount: BigInt(a.amount), deadline: BigInt(a.deadline) };
}

/** Same bytes as `AgreementEngine.hashAgreement` (keccak256(abi.encode(a))). */
export function hashAgreement(a: AgreementStruct): Hex {
  return keccak256(encodeAbiParameters(AGREEMENT_TUPLE, [agreementTuple(a)]));
}

/** Module addresses used anywhere in the tree (for allowlist checks). */
export function modulesOf(specs: ConditionSpec[], c: AgreementContracts): Address[] {
  const out = new Set<Address>();
  const walk = (s: ConditionSpec) => {
    const m = compileCondition(s, c).module;
    out.add(m);
    if (s.type === "all" || s.type === "any" || s.type === "threshold") s.of.forEach(walk);
  };
  specs.forEach(walk);
  return [...out];
}

export const FACTORY_READ_ABI = parseAbi(["function isCondition(address) view returns (bool)", "function isAsset(address) view returns (bool)"]);
export const ATTEST_ABI = parseAbi(["function attest(bytes32 agreementId)", "function attested(bytes32,address) view returns (bool)"]);
export const OBJECT_ABI = parseAbi(["function object(bytes32 agreementId)"]);
export const TRIGGER_ABI = parseAbi(["function trigger(bytes32 agreementId, bytes params, uint80 roundId)"]);
export const FEED_ABI = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);
export const REGISTRY_READ_ABI = parseAbi(["function statusOf(bytes32) view returns (uint8)"]);
const ICONDITION_ABI = parseAbi(["function isMet(bytes32 agreementId, bytes params) view returns (bool)"]);
/** Mirrors `enum Status` in contracts/src/interfaces/ISettlementRegistry.sol, in order. */
export const REGISTRY_STATUS = ["None", "Created", "PartiallyFunded", "Funded", "Settled", "Expired", "Refunded", "Cancelled", "Invalidated"] as const;

export type Prepared = { chainId: number; from: Address; to: Address; data: Hex; value: "0"; summary: string };

export type AgreementInput = {
  template?: string;
  conditions?: ConditionSpec[];
  /** Appended after the template's own conditions (e.g. an optional zkPass private proof gate). */
  extraConditions?: ConditionSpec[];
  params?: Record<string, unknown>;
  payer: string;
  payee: string;
  asset: string;
  amount: string;
  deadline: number;
  salt?: string;
};

export function describe(s: ConditionSpec): string {
  switch (s.type) {
    case "time_after":
      return `after ${new Date(s.at * 1000).toISOString()}`;
    case "before":
      return `before ${new Date(s.at * 1000).toISOString()}`;
    case "attest":
      return `${s.by} confirms`;
    case "deal_settled":
      return `settlement ${s.settlementId} has settled`;
    case "unless":
      return `after ${new Date(s.notBefore * 1000).toISOString()} unless ${s.by} objects first`;
    case "price":
      return `${s.feed} reports a price ${s.direction === "above" ? ">=" : "<="} ${s.threshold} (round at most ${s.maxAge}s old, after ${new Date(s.notBefore * 1000).toISOString()})`;
    case "zkpass":
      return `a zkPass ${s.schemaId} proof for ${s.subject} exists (at most ${s.maxAge}s old)`;
    case "all":
      return `all of (${s.of.map(describe).join("; ")})`;
    case "any":
      return `any of (${s.of.map(describe).join("; ")})`;
    case "threshold":
      return `${s.k} of (${s.of.map(describe).join("; ")})`;
  }
}

/** Validates the input, compiles the struct and checks the chain allowlists when a client is given. */
export async function prepareAgreement(input: AgreementInput, c: AgreementContracts, chainId: number, now: number, client?: PublicClient, salt?: Hex) {
  const payer = addr(input.payer, "payer");
  const payee = addr(input.payee, "payee");
  const asset = addr(input.asset, "asset");
  if (payer === payee) throw new AgreementError("payer and payee must differ");
  if (!/^\d+$/.test(String(input.amount)) || BigInt(input.amount) === 0n) throw new AgreementError("amount must be a positive base-unit integer string");
  const deadline = unix(input.deadline, "deadline");
  if (deadline <= now + 60) throw new AgreementError("deadline must be more than a minute in the future");
  let specs: ConditionSpec[];
  let template: Template | undefined;
  const extra = input.extraConditions ?? [];
  if (!Array.isArray(extra)) throw new AgreementError("extraConditions must be a list");
  const withExtra = (base: ConditionSpec[]) => {
    if (!extra.length) return base;
    if (base.length + extra.length > 16) throw new AgreementError("at most 16 top-level conditions");
    return [...base, ...extra];
  };
  if (input.template) {
    template = TEMPLATES.find((t) => t.id === input.template);
    if (!template) throw new AgreementError(`unknown template ${input.template}; GET /agreements/templates`);
    specs = withExtra(template.build({ ...(input.params ?? {}), payer, createdAt: now, deadline }));
  } else if (Array.isArray(input.conditions) && input.conditions.length) specs = withExtra(input.conditions);
  else throw new AgreementError("give a template or a conditions list");
  if (specs.length > 16) throw new AgreementError("at most 16 top-level conditions");
  const conditions = specs.map((s) => compileCondition(s, c));
  const s = (input.salt ?? salt) as Hex | undefined;
  if (!s || !/^0x[0-9a-fA-F]{64}$/.test(s)) throw new AgreementError("salt must be bytes32");
  const agreement: AgreementStruct = { payer, payee, asset, amount: String(input.amount), deadline, salt: s, conditions };

  if (client) {
    const mods = modulesOf(specs, c);
    const [assetOk, ...modOk] = await Promise.all([
      client.readContract({ address: c.factory, abi: FACTORY_READ_ABI, functionName: "isAsset", args: [asset] }),
      ...mods.map((m) => client.readContract({ address: c.factory, abi: FACTORY_READ_ABI, functionName: "isCondition", args: [m] })),
    ]);
    if (!assetOk) throw new AgreementError(`asset ${asset} is not listed on this chain`);
    const off = mods.filter((_, i) => !modOk[i]);
    if (off.length) throw new AgreementError(`condition module(s) not enabled on this chain: ${off.join(", ")}`);
  }

  const tuple = agreementTuple(agreement);
  const steps: Prepared[] = [
    {
      chainId,
      from: payer,
      to: asset,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [c.engine, BigInt(agreement.amount)] }),
      value: "0",
      summary: `Allow AgreementEngine to take ${agreement.amount} base units of ${asset}.`,
    },
    {
      chainId,
      from: payer,
      to: c.engine,
      data: encodeFunctionData({ abi: AGREEMENT_ENGINE_ABI, functionName: "create", args: [tuple] } as never),
      value: "0",
      summary: `Lock ${agreement.amount} base units for ${payee}. Released when: ${specs.map(describe).join(" AND ")}. Refundable to the payer after ${new Date(deadline * 1000).toISOString()}.`,
    },
  ];
  return { template: template?.id, conditions: specs, agreement, termsHash: hashAgreement(agreement), engine: c.engine, steps };
}

export type VestingInput = Omit<AgreementInput, "template" | "conditions" | "params" | "deadline"> & {
  firstUnlock: number;
  tranches: number;
  interval: number;
  /** seconds after each unlock before an unclaimed tranche may be refunded to the payer (default 30 days) */
  claimWindow?: number;
};

/**
 * Vesting as a schedule of time locks: `tranches` agreements, tranche i unlocks at firstUnlock + i*interval and pays
 * amount/tranches (the remainder on the last). One approve of the total, then one create per tranche. Not revocable:
 * once created, the payer cannot claw back an unvested tranche before its own deadline.
 */
export async function prepareVesting(input: VestingInput, c: AgreementContracts, chainId: number, now: number, client?: PublicClient, salt?: Hex) {
  const first = unix(input.firstUnlock, "firstUnlock");
  const n = Number(input.tranches);
  if (!Number.isInteger(n) || n < 1 || n > 24) throw new AgreementError("tranches must be 1..24");
  const interval = Number(input.interval);
  if (!Number.isInteger(interval) || interval < 60) throw new AgreementError("interval must be at least 60 seconds");
  const window = input.claimWindow === undefined ? 30 * 86400 : Number(input.claimWindow);
  if (!Number.isInteger(window) || window < 3600) throw new AgreementError("claimWindow must be at least 3600 seconds");
  if (first <= now) throw new AgreementError("firstUnlock must be in the future");
  if (!/^\d+$/.test(String(input.amount)) || BigInt(input.amount) < BigInt(n)) throw new AgreementError("amount must be a base-unit integer string of at least one unit per tranche");
  const s = (input.salt ?? salt) as Hex | undefined;
  if (!s || !/^0x[0-9a-fA-F]{64}$/.test(s)) throw new AgreementError("salt must be bytes32");
  const total = BigInt(input.amount);
  const each = total / BigInt(n);
  const tranches = [];
  for (let i = 0; i < n; i++) {
    const unlockAt = first + i * interval;
    const amount = i === n - 1 ? total - each * BigInt(n - 1) : each;
    const r = await prepareAgreement(
      { payer: input.payer, payee: input.payee, asset: input.asset, amount: amount.toString(), deadline: unlockAt + window, template: "time_lock", params: { unlockAt }, salt: keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [s, BigInt(i)])) },
      c,
      chainId,
      now,
      i === 0 ? client : undefined,
    );
    tranches.push({ index: i, unlockAt, amount: amount.toString(), agreement: r.agreement, termsHash: r.termsHash, create: r.steps[1]! });
  }
  const approve: Prepared = { ...tranches[0]!.create, to: getAddress(input.asset), data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [c.engine, total] }), summary: `Allow AgreementEngine to take ${total} base units of ${getAddress(input.asset)} for ${n} vesting tranches.` };
  return { engine: c.engine, total: total.toString(), tranches: tranches.map(({ create: _c, ...t }) => t), steps: [approve, ...tranches.map((t) => t.create)] };
}

/** Live state of one agreement: per-condition results plus what can be done now. */
export async function agreementStatus(client: PublicClient, c: AgreementContracts, id: Hex, a: AgreementStruct, now: number) {
  const tuple = agreementTuple(a);
  const [termsHash, closed] = (await client.readContract({ address: c.engine, abi: AGREEMENT_ENGINE_ABI, functionName: "records", args: [id] } as never)) as [Hex, boolean];
  const matches = termsHash.toLowerCase() === hashAgreement(a).toLowerCase();
  if (!matches) return { id, exists: termsHash !== `0x${"0".repeat(64)}`, termsMatch: false };
  const each = await Promise.all(
    a.conditions.map((x) => client.readContract({ address: x.module, abi: ICONDITION_ABI, functionName: "isMet", args: [id, x.params] }).catch(() => false)),
  );
  const [ok] = (await client.readContract({ address: c.engine, abi: AGREEMENT_ENGINE_ABI, functionName: "conditionsMet", args: [id, tuple] } as never)) as [boolean, bigint];
  const reg = c.registry ? Number(await client.readContract({ address: c.registry, abi: REGISTRY_READ_ABI, functionName: "statusOf", args: [id] })) : undefined;
  return {
    id,
    exists: true,
    termsMatch: true,
    closed,
    registryStatus: reg === undefined ? undefined : REGISTRY_STATUS[reg] ?? String(reg),
    conditionsMet: ok,
    conditions: each.map((met, i) => ({ index: i, module: a.conditions[i]!.module, met })),
    canFinalize: !closed && ok && now <= a.deadline,
    canRefund: !closed && now > a.deadline,
  };
}

export function prepareCall(c: AgreementContracts, chainId: number, kind: "finalize" | "refund", id: Hex, a: AgreementStruct, from: Address): Prepared {
  return {
    chainId,
    from,
    to: c.engine,
    data: encodeFunctionData({ abi: AGREEMENT_ENGINE_ABI, functionName: kind, args: [id, agreementTuple(a)] } as never),
    value: "0",
    summary: kind === "finalize" ? `Pay ${a.amount} base units to ${a.payee} (all conditions hold). Anyone may send this.` : `Return ${a.amount} base units to ${a.payer} (past the deadline). Anyone may send this.`,
  };
}

export function prepareObject(c: AgreementContracts, chainId: number, id: Hex, from: Address): Prepared {
  return {
    chainId,
    from,
    to: need(c, "objection", "ObjectionCondition"),
    data: encodeFunctionData({ abi: OBJECT_ABI, functionName: "object", args: [id] }),
    value: "0",
    summary: `Object to agreement ${id} as ${from}. Blocks release only where an optimistic condition names this wallet and its window is still open.`,
  };
}

/** Latch a price trigger with a feed round that crossed (keeps the release if the price moves back). */
export function prepareTrigger(c: AgreementContracts, chainId: number, id: Hex, params: Hex, roundId: bigint, from: Address): Prepared {
  return {
    chainId,
    from,
    to: need(c, "priceTrigger", "PriceTriggerCondition"),
    data: encodeFunctionData({ abi: TRIGGER_ABI, functionName: "trigger", args: [id, params, roundId] }),
    value: "0",
    summary: `Record feed round ${roundId} as the price trigger for agreement ${id}. Reverts unless that round crossed the threshold, was fresh and came after creation. Anyone may send it.`,
  };
}

export function prepareAttest(c: AgreementContracts, chainId: number, id: Hex, from: Address): Prepared {
  return {
    chainId,
    from,
    to: need(c, "attestation", "AttestationCondition"),
    data: encodeFunctionData({ abi: ATTEST_ABI, functionName: "attest", args: [id] }),
    value: "0",
    summary: `Confirm agreement ${id} as ${from}. Only counts for conditions that name this wallet.`,
  };
}
