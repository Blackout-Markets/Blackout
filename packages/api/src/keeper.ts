import { AGREEMENT_ENGINE_ABI, scanLogs } from "@blackout/proofs";
import { decodeFunctionData, type WalletClient, encodeFunctionData, getAddress, isAddressEqual, parseAbi, parseAbiItem, type Address, type Hex, type PublicClient } from "viem";
import { agreementTuple, hashAgreement, type AgreementStruct } from "./agreements";

/**
 * Agreement keeper ("nobody has to send the final transaction"). Finds AgreementEngine agreements from
 * chain data only, then sends `finalize` once every condition holds or `refund` after the deadline. Both are
 * permissionless and pay only the named payee / payer, so a keeper can delay but never redirect funds.
 *
 * Discovery: SettlementFactory.SettlementCreated logs, keep ids the engine has a record for, and recover the struct
 * from the create transaction input (a direct `create` call, or `AgentAccount.executeAsSession(agent, engine, 0,
 * create(...))`). Agreements created any other way (multicall, 4337 bundles) are reported as `unrecoverable`.
 */

const CREATED = parseAbiItem("event SettlementCreated(bytes32 indexed settlementId, address indexed creator, bytes32 indexed termsHash)");
const SESSION_ABI = parseAbi(["function executeAsSession(address agent, address target, uint256 value, bytes data) returns (bytes)"]);

export type KeeperContracts = { engine: Address; factory: Address };
export type Tracked = { id: Hex; agreement: AgreementStruct; createdBlock: bigint };
export type KeeperAction = { id: Hex; kind: "finalize" | "refund"; to: Address; data: Hex; payee: Address; payer: Address; amount: string };
export type KeeperReport = {
  scannedTo: bigint;
  tracked: number;
  unrecoverable: Hex[];
  waiting: Hex[];
  actions: KeeperAction[];
};

/** Recover the Agreement struct from a create tx input, or undefined. */
export function agreementFromInput(to: Address | null | undefined, input: Hex, engine: Address): AgreementStruct | undefined {
  if (!to) return undefined;
  let data = input;
  let target = to;
  if (!isAddressEqual(to, engine)) {
    try {
      const d = decodeFunctionData({ abi: SESSION_ABI, data: input });
      target = d.args[1];
      data = d.args[3];
    } catch {
      return undefined;
    }
  }
  if (!isAddressEqual(target, engine)) return undefined;
  try {
    const d = decodeFunctionData({ abi: AGREEMENT_ENGINE_ABI, data });
    if (d.functionName !== "create") return undefined;
    const a = d.args[0] as { payer: Address; payee: Address; asset: Address; amount: bigint; deadline: bigint; salt: Hex; conditions: readonly { module: Address; params: Hex }[] };
    return {
      payer: getAddress(a.payer),
      payee: getAddress(a.payee),
      asset: getAddress(a.asset),
      amount: a.amount.toString(),
      deadline: Number(a.deadline),
      salt: a.salt,
      conditions: a.conditions.map((c) => ({ module: getAddress(c.module), params: c.params })),
    };
  } catch {
    return undefined;
  }
}

export class AgreementKeeper {
  private tracked = new Map<string, Tracked>();
  private done = new Set<string>();
  private unrecoverable = new Set<Hex>();
  private next: bigint;

  constructor(
    private readonly client: PublicClient,
    private readonly c: KeeperContracts,
    fromBlock: bigint,
    private readonly opts: { maxRange?: bigint } = {},
  ) {
    this.next = fromBlock;
  }

  /** Index new agreements up to the head. Safe to call repeatedly (each block is read once). */
  async sync(): Promise<bigint> {
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    if (head < this.next) return head;
    const fetch = (r: { fromBlock: bigint; toBlock: bigint }) => this.client.getLogs({ address: this.c.factory, event: CREATED, fromBlock: r.fromBlock, toBlock: r.toBlock });
    const logs = await scanLogs({ client: this.client, fromBlock: this.next, toBlock: head, maxRange: this.opts.maxRange, fetch });
    for (const l of logs) {
      const id = l.args.settlementId!;
      if (this.tracked.has(id.toLowerCase()) || this.done.has(id.toLowerCase())) continue;
      const [termsHash] = (await this.client.readContract({ address: this.c.engine, abi: AGREEMENT_ENGINE_ABI, functionName: "records", args: [id] } as never)) as [Hex, boolean];
      if (/^0x0+$/.test(termsHash)) continue; // an escrow deal or another module, not an agreement
      const tx = await this.client.getTransaction({ hash: l.transactionHash! });
      const a = agreementFromInput(tx.to, tx.input, this.c.engine);
      if (!a || hashAgreement(a).toLowerCase() !== termsHash.toLowerCase()) {
        this.unrecoverable.add(id);
        continue;
      }
      this.tracked.set(id.toLowerCase(), { id, agreement: a, createdBlock: l.blockNumber! });
    }
    this.next = head + 1n;
    return head;
  }

  /** What could be sent right now (does not send). */
  async plan(now: number): Promise<KeeperReport> {
    const scannedTo = this.next - 1n;
    const actions: KeeperAction[] = [];
    const waiting: Hex[] = [];
    for (const [k, t] of this.tracked) {
      const [, closed] = (await this.client.readContract({ address: this.c.engine, abi: AGREEMENT_ENGINE_ABI, functionName: "records", args: [t.id] } as never)) as [Hex, boolean];
      if (closed) {
        this.tracked.delete(k);
        this.done.add(k);
        continue;
      }
      const a = t.agreement;
      const tuple = agreementTuple(a);
      let kind: "finalize" | "refund" | undefined;
      if (now > a.deadline) kind = "refund";
      else {
        const [ok] = (await this.client.readContract({ address: this.c.engine, abi: AGREEMENT_ENGINE_ABI, functionName: "conditionsMet", args: [t.id, tuple] } as never)) as [boolean, bigint];
        if (ok) kind = "finalize";
      }
      if (!kind) {
        waiting.push(t.id);
        continue;
      }
      actions.push({
        id: t.id,
        kind,
        to: this.c.engine,
        data: encodeFunctionData({ abi: AGREEMENT_ENGINE_ABI, functionName: kind, args: [t.id, tuple] } as never),
        payee: a.payee,
        payer: a.payer,
        amount: a.amount,
      });
    }
    return { scannedTo, tracked: this.tracked.size, unrecoverable: [...this.unrecoverable], waiting, actions };
  }

  /** Mark an id as handled after its tx confirmed (or another keeper beat us to it). */
  settled(id: Hex) {
    this.tracked.delete(id.toLowerCase());
    this.done.add(id.toLowerCase());
  }
}

export type KeeperSent = { id: Hex; kind: KeeperAction["kind"]; amount: string; to: Address; hash?: Hex; status: "success" | "reverted" | "skipped"; reason?: string; at: number };
export type KeeperTick = { head: bigint; at: number; tracked: number; waiting: number; unrecoverable: number; sent: KeeperSent[] };

/**
 * One keeper round: index, plan against the head block time, then (with a wallet) simulate and send each action.
 * A failed simulation is skipped (another keeper won, or a condition flipped); the next round re-reads chain state.
 */
export async function keeperTick(keeper: AgreementKeeper, client: PublicClient, wallet?: WalletClient): Promise<KeeperTick> {
  const head = await keeper.sync();
  const block = await client.getBlock({ blockNumber: head });
  const at = Number(block.timestamp);
  const r = await keeper.plan(at);
  const sent: KeeperSent[] = [];
  for (const a of r.actions) {
    const to = a.kind === "finalize" ? a.payee : a.payer;
    if (!wallet?.account) {
      sent.push({ id: a.id, kind: a.kind, amount: a.amount, to, status: "skipped", reason: "plan only", at });
      continue;
    }
    try {
      await client.call({ account: wallet.account.address, to: a.to, data: a.data });
      const hash = await wallet.sendTransaction({ account: wallet.account, chain: wallet.chain, to: a.to, data: a.data });
      const rc = await client.waitForTransactionReceipt({ hash });
      if (rc.status === "success") keeper.settled(a.id);
      sent.push({ id: a.id, kind: a.kind, amount: a.amount, to, hash, status: rc.status, at });
    } catch (e) {
      sent.push({ id: a.id, kind: a.kind, amount: a.amount, to, status: "skipped", reason: (e as Error).message.split("\n")[0], at });
    }
  }
  return { head, at, tracked: r.tracked, waiting: r.waiting.length, unrecoverable: r.unrecoverable.length, sent };
}
