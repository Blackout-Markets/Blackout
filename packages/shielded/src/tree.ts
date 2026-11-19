import { hashPair } from "./field";

export const TREE_DEPTH = 20;

let zeros: bigint[] | null = null;

/** zeros[h] = root of an empty subtree of height h (zeros[0] = empty leaf = 0). */
export function emptySubtrees(): bigint[] {
  if (!zeros) {
    zeros = [0n];
    for (let h = 1; h <= TREE_DEPTH; h++) zeros.push(hashPair(zeros[h - 1]!, zeros[h - 1]!));
  }
  return zeros;
}

/**
 * Client mirror of the vault's append-only commitment tree. Leaves arrive in pairs (two outputs per
 * transact). Keeps all leaves; fine for a testnet demo (2^20 leaves max), an indexer replaces it later.
 */
export class CommitmentTree {
  readonly leaves: bigint[] = [];

  clone(): CommitmentTree {
    const t = new CommitmentTree();
    t.leaves.push(...this.leaves);
    return t;
  }

  get nextIndex(): number {
    return this.leaves.length;
  }

  insertPair(a: bigint, b: bigint): void {
    if (this.leaves.length % 2 !== 0) throw new Error("tree out of pair alignment");
    if (this.leaves.length + 2 > 2 ** TREE_DEPTH) throw new Error("tree full");
    this.leaves.push(a, b);
  }

  /** Node value at (level, index); level 0 = leaves. */
  private node(level: number, index: number, cache: Map<string, bigint>): bigint {
    const z = emptySubtrees();
    const width = Math.ceil(this.leaves.length / 2 ** level);
    if (index >= width) return z[level]!;
    if (level === 0) return this.leaves[index]!;
    const key = `${level}:${index}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const v = hashPair(this.node(level - 1, 2 * index, cache), this.node(level - 1, 2 * index + 1, cache));
    cache.set(key, v);
    return v;
  }

  root(): bigint {
    return this.node(TREE_DEPTH, 0, new Map());
  }

  /** Sibling path of a leaf, bottom-up (TREE_DEPTH entries). */
  path(leafIndex: number): bigint[] {
    if (leafIndex >= this.leaves.length) throw new Error("leaf not in tree");
    return this.siblings(0, leafIndex);
  }

  /** Path from the next free pair slot (level 1) to the root: TREE_DEPTH - 1 entries. */
  insertPath(): { pairIndex: number; path: bigint[] } {
    const pairIndex = this.leaves.length / 2;
    return { pairIndex, path: this.siblings(1, pairIndex) };
  }

  private siblings(fromLevel: number, index: number): bigint[] {
    const cache = new Map<string, bigint>();
    const out: bigint[] = [];
    let i = index;
    for (let level = fromLevel; level < TREE_DEPTH; level++) {
      out.push(this.node(level, i ^ 1, cache));
      i >>= 1;
    }
    return out;
  }
}
