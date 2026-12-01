import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { explorerAddressUrl, explorerTxUrl, robinhoodMainnet } from "@blackout/chains";

/**
 * Agent Proof Run (packages/agent-policy/scripts/proof.ts). Every agent call was sent straight to
 * AgentAccount.executeAsSession on mainnet, so each refusal is the contract's own revert, not the API's.
 * Read from contracts/deployments/agent-proof-<id>.json; a missing file renders nothing.
 */
type Step = { step: string; expect: string; result: string; tx: string };
type Proof = { chainId: number; generatedAt: string; agentAccount: string; agent: string; passed: number; total: number; steps: Step[] };

async function load(id: number): Promise<Proof | undefined> {
  try {
    return JSON.parse(await readFile(resolve(process.cwd(), `../../contracts/deployments/agent-proof-${id}.json`), "utf8")) as Proof;
  } catch {
    return undefined;
  }
}

export async function AgentProof() {
  const id = robinhoodMainnet.id;
  const p = await load(id);
  if (!p) return null;
  const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
  return (
    <section className="mt-16 border-t border-line pt-10" id="proof">
      <p className="label flex flex-wrap justify-between gap-2">
        <span>Verified on mainnet {id}</span>
        <span>
          {p.passed}/{p.total} as expected · {p.generatedAt.slice(0, 10)}
        </span>
      </p>
      <h2 className="display mt-3 text-3xl">The limits hold without us.</h2>
      <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-fg-2">
        A fresh agent key was granted a session on{" "}
        <a
          className="font-mono text-[13px] underline hover:text-fg"
          href={explorerAddressUrl(id, p.agentAccount)}
          target="_blank"
          rel="noreferrer"
        >
          {short(p.agentAccount)}
        </a>{" "}
        and then sent every call straight to the contract, with no API, MCP server or policy engine in between. Each
        refusal below is a reverted transaction you can open on the explorer.
      </p>
      <ul className="mt-8">
        {p.steps.map((s) => {
          const ok = s.expect === s.result;
          const blocked = s.result !== "success";
          return (
            <li
              key={s.tx}
              className="grid gap-x-6 gap-y-1 border-b border-line py-3 text-[14px] sm:grid-cols-[1fr_190px_150px]"
            >
              <span className="text-fg">{s.step}</span>
              <span className={`font-mono text-[12px] ${blocked ? "text-fg" : "text-fg-2"}`}>
                {ok ? (blocked ? `blocked · ${s.result}` : "ok") : `unexpected · ${s.result}`}
              </span>
              <a
                href={explorerTxUrl(id, s.tx)}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-[12px] text-fg-2 hover:text-fg"
              >
                {short(s.tx)}
              </a>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 text-[13px] text-fg-2">
        Re-run it yourself: <code className="font-mono">pnpm --filter @blackout/agent-policy proof</code> against anvil
        or any chain.
      </p>
    </section>
  );
}
