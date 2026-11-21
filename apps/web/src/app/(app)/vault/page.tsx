import type { Metadata } from "next";
import { ProveBench } from "@/components/shielded/prove-bench";

export const metadata: Metadata = { title: "Shielded Vault" };

const OPS = [
  ["Deposit", "Public ERC-20 in, private note out", "Amount and asset are public, the owner is not"],
  ["Transfer", "Notes in, notes out", "Nothing but nullifiers, commitments and ciphertexts"],
  ["Withdraw", "Note in, public ERC-20 out", "Amount, asset and recipient are public, the sender is not"],
] as const;

export default function Page() {
  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Module M3 · Shielded Settlement</p>
      <h1 className="display mt-3 text-4xl sm:text-5xl">Shielded Vault</h1>
      <p className="mt-4 max-w-2xl text-fg-2">
        Value inside the vault lives as private notes. Every move is one zero-knowledge proof, checked on-chain, that
        the notes exist, belong to the sender, are unspent and add up. The chain records commitments and nullifiers, not
        balances.
      </p>
      <p className="mt-6 max-w-3xl border-l-2 border-warn pl-3 font-mono text-xs leading-relaxed text-fg-2">
        Deployed on Robinhood Chain Testnet; internally reviewed, not independently audited. Deposit, private transfer,
        double-spend rejection and withdrawal have run end to end on testnet with real proofs. The prover below is the
        real one, running on test data in your browser.
      </p>

      <div className="mt-10 rounded-[14px] border border-line">
        <div className="hidden grid-cols-[140px_1fr_1fr] gap-6 border-b border-line bg-ink-925 px-5 py-3 font-mono text-[11px] uppercase tracking-wider text-fg-3 sm:grid">
          <span>Operation</span>
          <span>Moves</span>
          <span>Visible on-chain</span>
        </div>
        <ul className="divide-y divide-line">
          {OPS.map(([op, moves, seen]) => (
            <li key={op} className="grid gap-1 px-5 py-4 text-sm sm:grid-cols-[140px_1fr_1fr] sm:gap-6">
              <span className="text-fg">{op}</span>
              <span className="text-fg-2">{moves}</span>
              <span className="text-fg-3 sm:text-fg-2">{seen}</span>
            </li>
          ))}
        </ul>
      </div>

      <section className="mt-14">
        <p className="label">Client-side proving</p>
        <h2 className="display mt-3 text-2xl">Your keys never leave this device</h2>
        <p className="mt-3 mb-8 max-w-2xl text-sm text-fg-2">
          Proofs are generated where the note secrets are. Run the circuit here to see how long it takes on this
          machine.
        </p>
        <ProveBench />
      </section>
    </main>
  );
}
