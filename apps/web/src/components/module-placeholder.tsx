import { MILESTONES } from "@/lib/capabilities";

/** Honest empty state for protocol modules that are not shipped yet (Phase 0 expected output). */
export function ModulePlaceholder({ title, milestone, summary }: { title: string; milestone: string; summary: string }) {
  const m = MILESTONES.find((x) => x.id === milestone);
  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-10 sm:px-6 sm:py-16">
      <p className="font-mono text-xs uppercase tracking-wider text-fg-3">Module · {milestone}</p>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-4 max-w-2xl text-fg-2">{summary}</p>
      <div className="mt-10 rounded-lg border border-line bg-ink-900 p-6">
        <p className="font-mono text-xs text-fg-3">STATUS</p>
        <p className="mt-2 font-mono text-sm text-fg">NOT DEPLOYED · {m?.name ?? milestone}</p>
        <p className="mt-4 text-sm text-fg-2">
          No data is shown here until the module is live on Robinhood Chain Testnet.
        </p>
      </div>
    </main>
  );
}
