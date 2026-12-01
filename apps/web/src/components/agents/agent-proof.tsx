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

/**
 * Shielded agent run (packages/shielded/scripts/agent-demo.ts) on mainnet: real UltraHonk proofs, an allowance note
 * in the agent's own shielded keys, ShieldedAgent policy refusals, expiry auto-return and full cleanup.
 * Read from contracts/deployments/agent-shielded-proof-<id>.json; a missing file renders nothing.
 */
type ShieldedStep = { step: string; result: string; tx?: string };
type ShieldedProof = { chainId: number; generatedAt: string; vault: string; passed: boolean; steps: ShieldedStep[] };

export async function ShieldedAgentProof() {
  const id = robinhoodMainnet.id;
  let p: ShieldedProof;
  try {
    p = JSON.parse(
      await readFile(resolve(process.cwd(), `../../contracts/deployments/agent-shielded-proof-${id}.json`), "utf8"),
    ) as ShieldedProof;
  } catch {
    return null;
  }
  const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
  const label = (r: string) => (r === "ok" ? "ok" : r.startsWith("refused ") ? `blocked · ${r.slice(8)}` : r);
  return (
    <section className="mt-16 border-t border-line pt-10" id="shielded-proof">
      <p className="label flex flex-wrap justify-between gap-2">
        <span>Shielded agent · mainnet {id}</span>
        <span>
          {p.passed ? "all as expected" : "unexpected result"} · {p.generatedAt.slice(0, 10)}
        </span>
      </p>
      <h2 className="display mt-3 text-3xl">A private allowance, not the keys.</h2>
      <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-fg-2">
        The agent got its own shielded keys and a private allowance note from the owner. Its policy refused a stranger
        payout and an over-cap spend before any proof was made, a rogue agent could not touch the owner&apos;s notes,
        and when the grant expired the agent returned the rest to the owner. Every proof is a real UltraHonk proof
        verified by the{" "}
        <a className="underline hover:text-fg" href={explorerAddressUrl(id, p.vault)} target="_blank" rel="noreferrer">
          ShieldedVault
        </a>
        .
      </p>
      <ul className="mt-8">
        {p.steps.map((s) => (
          <li
            key={s.step}
            className="grid gap-x-6 gap-y-1 border-b border-line py-3 text-[14px] sm:grid-cols-[1fr_230px_150px]"
          >
            <span className="text-fg">{s.step.replace(/\d{12,}/g, (n) => `${Number(n) / 1e13}`)}</span>
            <span className="font-mono text-[12px] text-fg-2">
              {label(s.result).replace(/\d{12,}/g, (n) => `${Number(n) / 1e13}`)}
            </span>
            {s.tx ? (
              <a
                href={explorerTxUrl(id, s.tx)}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-[12px] text-fg-2 hover:text-fg"
              >
                {short(s.tx)}
              </a>
            ) : (
              <span className="font-mono text-[12px] text-fg-2">no tx</span>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[13px] text-fg-2">
        Amounts in units of 0.00001 TSLA; everything was returned. Re-run:{" "}
        <code className="font-mono">pnpm --filter @blackout/shielded agent-demo</code>.
      </p>
    </section>
  );
}
