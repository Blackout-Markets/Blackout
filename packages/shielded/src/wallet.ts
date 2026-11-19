import { openJson, sealJson, type Envelope } from "@blackout/private-rfq";
import type { Hex } from "viem";
import { fieldToHex, hexToField, nullifierOf } from "./field";
import { commitmentOf, decryptNote, type Note, type ShieldedKeys } from "./keys";
import { CommitmentTree } from "./tree";
import type { SpendInput } from "./tx";

export type CommitmentEvent = { commitment: Hex; index: number; encryptedOutput: Hex };
export type OwnedNote = SpendInput & { commitment: bigint; nullifier: bigint };

/**
 * Local view of the vault: rebuilds the commitment tree from NewCommitment events, trial-decrypts each
 * output with the viewing key, and marks notes spent from NewNullifier events. Note secrets stay here.
 */
export class ShieldedWallet {
  readonly tree = new CommitmentTree();
  private readonly notes = new Map<bigint, OwnedNote>(); // by nullifier
  private readonly spent = new Set<bigint>();

  constructor(readonly keys: ShieldedKeys) {}

  /** Events must arrive in index order, two per transact. */
  ingestCommitments(events: CommitmentEvent[]): void {
    const sorted = [...events].sort((a, b) => a.index - b.index);
    for (let i = 0; i < sorted.length; i += 2) {
      const [a, b] = [sorted[i]!, sorted[i + 1]];
      if (!b || a.index !== this.tree.nextIndex || b.index !== a.index + 1)
        throw new Error(`gap in commitments at ${a.index}`);
      this.tree.insertPair(hexToField(a.commitment), hexToField(b.commitment));
      for (const e of [a, b]) this.tryOwn(e);
    }
  }

  ingestNullifiers(nullifiers: Hex[]): void {
    for (const n of nullifiers) this.spent.add(hexToField(n));
  }

  private tryOwn(e: CommitmentEvent) {
    const c = hexToField(e.commitment);
    const note = decryptNote(this.keys, e.encryptedOutput, c);
    if (!note || note.amount === 0n) return;
    const nullifier = nullifierOf(this.keys.spendSecret, c, BigInt(e.index));
    this.notes.set(nullifier, { note, leafIndex: e.index, commitment: c, nullifier });
  }

  unspent(asset?: bigint): OwnedNote[] {
    return [...this.notes.values()].filter(
      (n) => !this.spent.has(n.nullifier) && (asset === undefined || n.note.asset === asset),
    );
  }

  balance(asset: bigint): bigint {
    return this.unspent(asset).reduce((a, n) => a + n.note.amount, 0n);
  }

  /** Up to two notes covering `amount`, largest first. Throws if two notes are not enough. */
  select(asset: bigint, amount: bigint): OwnedNote[] {
    const pool = this.unspent(asset).sort((a, b) => (b.note.amount > a.note.amount ? 1 : -1));
    const picked: OwnedNote[] = [];
    let sum = 0n;
    for (const n of pool) {
      if (sum >= amount || picked.length === 2) break;
      picked.push(n);
      sum += n.note.amount;
    }
    if (sum < amount) throw new Error("not enough shielded balance in two notes; merge notes first");
    return picked;
  }

  /** Encrypted backup of owned notes, sealed to the wallet's own viewing key (KEY_MANAGEMENT_SPEC §4). */
  exportEncrypted(): Envelope {
    const rows = [...this.notes.values()].map((n) => ({
      leafIndex: n.leafIndex,
      asset: fieldToHex(n.note.asset),
      amount: n.note.amount.toString(),
      blinding: fieldToHex(n.note.blinding),
    }));
    return sealJson(this.keys.viewing.publicKey, rows, STORE_AAD);
  }

  importEncrypted(env: Envelope): number {
    const rows = openJson(this.keys.viewing, env, STORE_AAD) as {
      leafIndex: number;
      asset: Hex;
      amount: string;
      blinding: Hex;
    }[];
    for (const r of rows) {
      const note: Note = {
        asset: hexToField(r.asset),
        amount: BigInt(r.amount),
        owner: this.keys.owner,
        blinding: hexToField(r.blinding),
      };
      const c = commitmentOf(note);
      const nullifier = nullifierOf(this.keys.spendSecret, c, BigInt(r.leafIndex));
      this.notes.set(nullifier, { note, leafIndex: r.leafIndex, commitment: c, nullifier });
    }
    return rows.length;
  }
}

const STORE_AAD = new TextEncoder().encode("blackout/note-store/v1");
