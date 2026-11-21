/**
 * Resync-and-retry for shielded transactions (INTERNAL_AUDIT BO-04).
 *
 * A transact proof is bound to the vault's tree at proving time: its insertion starts from `currentRoot()`, so any
 * other transaction that lands first makes it revert (`InvalidProof`, or `UnknownRoot` once the spent root leaves
 * the history). Funds are never at risk, but without a retry one busy vault (or a griefer paying gas) can keep a user
 * from ever getting through. This helper re-reads the vault, re-proves against the fresh tree and resends, and checks
 * the root before sending so a stale proof costs no gas.
 */

/** Selectors of the ShieldedVault errors that mean "the tree moved under this proof". */
export const STALE_PROOF_ERRORS = {
  UnknownRoot: "0x8c520116",
  InvalidProof: "0x09bde339",
} as const;

export type ResyncSteps<T> = {
  /** Pull new NewCommitment / NewNullifier events into the wallet (contiguous from its tree's nextIndex). */
  sync(): Promise<void>;
  /** Plan and prove against the wallet's current tree (re-select notes: a note may have been spent meanwhile). */
  build(): Promise<T>;
  /** The tree root the built proof starts from (TransactPlan.root). */
  rootOf(built: T): bigint;
  /** ShieldedVault.currentRoot() */
  currentRoot(): Promise<bigint>;
  /** Submit and wait; throws on revert. */
  send(built: T): Promise<`0x${string}`>;
};

export class StaleProofError extends Error {
  constructor(readonly attempts: number) {
    super(`shielded tx kept going stale (${attempts} attempts): the vault tree moved before each proof landed`);
  }
}

/** True for a revert caused by the tree moving (by name or selector, anywhere in the error chain). */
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
    if ((await steps.currentRoot()) !== steps.rootOf(built)) {
      // the tree moved while proving: re-prove without paying gas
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
