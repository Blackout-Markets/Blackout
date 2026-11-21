/**
 * Resync-and-retry for shielded transactions (INTERNAL_AUDIT BO-04).
 *
 * Since the structural BO-04 fix a transact proof depends on the tree only through its membership root, and the
 * vault accepts any of its last ROOT_HISTORY_SIZE (64) roots. Other transactions landing first no longer invalidate
 * it. A proof only goes stale when its root has dropped out of that window (64+ transactions landed meanwhile),
 * which reverts with `UnknownRoot`. This helper checks the root before sending (a stale proof costs no gas) and
 * otherwise re-syncs, re-proves and resends, a bounded number of times.
 */

/** Selector of the ShieldedVault error that means "this proof's root left the history window". */
export const STALE_PROOF_ERRORS = {
  UnknownRoot: "0x8c520116",
} as const;

export type ResyncSteps<T> = {
  /** Pull new NewCommitment / NewNullifier events into the wallet (contiguous from its tree's nextIndex). */
  sync(): Promise<void>;
  /** Plan and prove against the wallet's current tree (re-select notes: a note may have been spent meanwhile). */
  build(): Promise<T>;
  /** The membership root the built proof uses (TransactPlan.root). */
  rootOf(built: T): bigint;
  /** ShieldedVault.isKnownRoot(root) */
  isKnownRoot(root: bigint): Promise<boolean>;
  /** Submit and wait; throws on revert. */
  send(built: T): Promise<`0x${string}`>;
};

export class StaleProofError extends Error {
  constructor(readonly attempts: number) {
    super(`shielded tx kept going stale (${attempts} attempts): each proof's root left the vault's root history before it landed`);
  }
}

/** True for an `UnknownRoot` revert (by name or selector, anywhere in the error chain). */
export function isStaleProofError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let e: unknown = err;
  while (e && typeof e === "object" && !seen.has(e)) {
    seen.add(e);
    const o = e as { message?: unknown; shortMessage?: unknown; data?: unknown; errorName?: unknown; cause?: unknown };
    const text = [o.message, o.shortMessage, o.errorName, typeof o.data === "string" ? o.data : (o.data as { errorName?: unknown })?.errorName]
      .filter((x) => typeof x === "string")
      .join(" ");
    for (const [name, sel] of Object.entries(STALE_PROOF_ERRORS)) if (text.includes(name) || text.includes(sel)) return true;
    e = o.cause;
  }
  return false;
}

export async function transactWithResync<T>(
  steps: ResyncSteps<T>,
  opts: { maxAttempts?: number; onRetry?: (attempt: number, reason: "stale-root" | "reverted") => void } = {},
): Promise<`0x${string}`> {
  const max = opts.maxAttempts ?? 3;
  for (let attempt = 1; attempt <= max; attempt++) {
    await steps.sync();
    const built = await steps.build();
    if (!(await steps.isKnownRoot(steps.rootOf(built)))) {
      // the root already left the history window: re-prove without paying gas
      if (attempt < max) opts.onRetry?.(attempt, "stale-root");
      continue;
    }
    try {
      return await steps.send(built);
    } catch (err) {
      if (!isStaleProofError(err)) throw err;
      if (attempt < max) opts.onRetry?.(attempt, "reverted");
    }
  }
  throw new StaleProofError(max);
}
