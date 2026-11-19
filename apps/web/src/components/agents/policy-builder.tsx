"use client";

import {
  AGENT_ACCOUNT_ADMIN_ABI,
  policyHash,
  POLICY_TYPED,
  t1SessionCalls,
  toSessionGrant,
  type AgentAction,
} from "@blackout/agent-policy";
import { AgentPolicy } from "@blackout/schemas";
import { useEffect, useMemo, useState } from "react";
import { getAddress, isAddress, toHex, verifyTypedData, type Address, type Hex } from "viem";
import { useAccount, useReadContract, useSignTypedData, useWriteContract } from "wagmi";

export type PolicyMarket = { symbol: string; address: Address };
type ChainId = 46630 | 4663 | 31337;
type Props = { chainId: ChainId; markets: PolicyMarket[]; escrow?: Address; usd: { symbol: string; address: Address; decimals: number } };

/** Actions an AgentAccount session can perform in v1 (brief §11.2). WITHDRAW is never offered. */
const ACTIONS: { id: AgentAction; label: string; onchain: boolean }[] = [
  { id: "CREATE_RFQ", label: "Open RFQs", onchain: false },
  { id: "QUOTE", label: "Quote", onchain: false },
  { id: "ACCEPT", label: "Accept quotes", onchain: false },
  { id: "FUND", label: "Fund settlements", onchain: true },
  { id: "REFUND", label: "Refund after expiry", onchain: true },
];

const SESSION_ABI = [
  {
    type: "function",
    name: "sessions",
    stateMutability: "view",
    inputs: [{ name: "agent", type: "address" }],
    outputs: [
      { name: "validAfter", type: "uint48" },
      { name: "validUntil", type: "uint48" },
      { name: "epoch", type: "uint64" },
      { name: "policyHash", type: "bytes32" },
    ],
  },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

const field = "mt-1 w-full rounded-md border border-line bg-ink-950 px-3 py-2 font-mono text-sm text-fg outline-none focus:border-fg-2";

export function PolicyBuilder({ chainId, markets, escrow, usd }: Props) {
  const account = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const { writeContractAsync, isPending } = useWriteContract();

  const [agentAccount, setAgentAccount] = useState("");
  const [agentKey, setAgentKey] = useState("");
  const [picked, setPicked] = useState<Address[]>(markets.slice(0, 3).map((m) => m.address));
  const [actions, setActions] = useState<AgentAction[]>(["CREATE_RFQ", "ACCEPT", "FUND"]);
  const [perTrade, setPerTrade] = useState("1000");
  const [daily, setDaily] = useState("1500");
  const [hours, setHours] = useState("24");
  const [maxOpen, setMaxOpen] = useState("3");
  const [nonce] = useState(() => toHex(crypto.getRandomValues(new Uint8Array(32))));
  const [signed, setSigned] = useState<{ policy: AgentPolicy; signature: Hex } | null>(null);
  const [status, setStatus] = useState<string>("");
  // wall clock for the draft window and session expiry; ticks so "active until" stays honest
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);

  const owner = account.address;
  const acct = isAddress(agentAccount) ? getAddress(agentAccount) : undefined;
  const key = isAddress(agentKey) ? getAddress(agentKey) : undefined;

  const onchainOwner = useReadContract({ address: acct, abi: SESSION_ABI, functionName: "owner", chainId, query: { enabled: !!acct } });
  const session = useReadContract({
    address: acct,
    abi: SESSION_ABI,
    functionName: "sessions",
    args: key ? [key] : undefined,
    chainId,
    query: { enabled: !!acct && !!key, refetchInterval: 6000 },
  });

  // Draft, rebuilt on every edit. validAfter is "now"; a stale draft is caught by the schema on signing.
  const draft = useMemo(() => {
    if (!owner || !key) return { error: "Connect the owner wallet and enter the agent key." } as const;
    const r = AgentPolicy.safeParse({
      owner,
      agentKey: key,
      validAfter: now,
      validUntil: now + Math.round(Number(hours) * 3600),
      allowedMarkets: picked,
      allowedContracts: escrow ? [escrow] : [],
      allowedActions: actions,
      maxPerTradeUsd: perTrade,
      maxDailyUsd: daily,
      maxOpenIntents: Number(maxOpen),
      allowWithdraw: false,
      policyNonce: nonce,
    });
    if (!r.success) return { error: r.error.issues.map((i) => `${i.path.join(".") || "policy"}: ${i.message}`).join("; ") } as const;
    if (Number(perTrade) > Number(daily)) return { error: "Per-trade cap is above the daily cap." } as const;
    return { policy: r.data } as const;
  }, [owner, key, now, hours, picked, escrow, actions, perTrade, daily, maxOpen, nonce]);

  const grant = useMemo(() => {
    const p = signed?.policy;
    if (!p || !escrow) return undefined;
    return toSessionGrant(p, t1SessionCalls(escrow, usd.address), usd);
  }, [signed, escrow, usd]);

  const wrongChain = account.status === "connected" && account.chainId !== chainId;
  const notOwner = !!onchainOwner.data && !!owner && getAddress(onchainOwner.data) !== getAddress(owner);
  const live = session.data && signed && session.data[3] === policyHash(signed.policy) && Number(session.data[1]) > now;

  async function sign() {
    if (!("policy" in draft) || !draft.policy || !owner) return;
    setStatus("");
    try {
      const p = draft.policy;
      const signature = await signTypedDataAsync({
        ...POLICY_TYPED,
        account: owner,
        message: {
          ...p,
          validAfter: BigInt(p.validAfter),
          validUntil: BigInt(p.validUntil),
          policyNonce: p.policyNonce as Hex,
        },
      } as Parameters<typeof signTypedDataAsync>[0]);
      // self-check: the signature must recover to the owner, as the API/MCP policy engine will require
      const ok = await verifyTypedData({ ...POLICY_TYPED, address: owner, signature, message: { ...p, validAfter: BigInt(p.validAfter), validUntil: BigInt(p.validUntil), policyNonce: p.policyNonce as Hex } } as Parameters<typeof verifyTypedData>[0]);
      setSigned({ policy: p, signature });
      setStatus(ok ? "Policy signed. Signature verified against the owner." : "Signature did not verify against the owner (smart-wallet signer?).");
    } catch (e) {
      setStatus(e instanceof Error ? e.message.split("\n")[0]! : String(e));
    }
  }

  async function sendGrant() {
    if (!grant || !acct) return;
    setStatus("");
    try {
      const hash = await writeContractAsync({
        address: acct,
        abi: AGENT_ACCOUNT_ADMIN_ABI,
        functionName: "grantSession",
        chainId,
        args: [grant.agent, grant.validAfter, grant.validUntil, grant.policyHash, grant.calls, grant.limits],
      });
      setStatus(`grantSession sent: ${hash}`);
      void session.refetch();
    } catch (e) {
      setStatus(e instanceof Error ? e.message.split("\n")[0]! : String(e));
    }
  }

  async function revoke() {
    if (!acct || !key) return;
    try {
      const hash = await writeContractAsync({ address: acct, abi: AGENT_ACCOUNT_ADMIN_ABI, functionName: "revokeSession", chainId, args: [key] });
      setStatus(`revokeSession sent: ${hash}`);
      void session.refetch();
    } catch (e) {
      setStatus(e instanceof Error ? e.message.split("\n")[0]! : String(e));
    }
  }

  function download() {
    if (!signed) return;
    const blob = new Blob([JSON.stringify(signed, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `agent-policy-${signed.policy.agentKey.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const toggle = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

  return (
    <div className="mt-10 grid gap-6 lg:grid-cols-[1.3fr_1fr]">
      <section className="panel p-6">
        <p className="label">1 · Policy</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-fg-2">
            AgentAccount
            <input className={field} placeholder="0x… smart account you own" value={agentAccount} onChange={(e) => setAgentAccount(e.target.value.trim())} />
          </label>
          <label className="text-sm text-fg-2">
            Agent session key
            <input className={field} placeholder="0x… key the agent runs with" value={agentKey} onChange={(e) => setAgentKey(e.target.value.trim())} />
          </label>
          <label className="text-sm text-fg-2">
            Max per trade ({usd.symbol})
            <input className={field} inputMode="decimal" value={perTrade} onChange={(e) => setPerTrade(e.target.value)} />
          </label>
          <label className="text-sm text-fg-2">
            Max per day ({usd.symbol}, resets 00:00 UTC)
            <input className={field} inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} />
          </label>
          <label className="text-sm text-fg-2">
            Valid for (hours)
            <input className={field} inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} />
          </label>
          <label className="text-sm text-fg-2">
            Max open RFQs
            <input className={field} inputMode="numeric" value={maxOpen} onChange={(e) => setMaxOpen(e.target.value)} />
          </label>
        </div>

        <p className="label mt-6">Actions</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {ACTIONS.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setActions(toggle(actions, a.id))}
              className={`rounded-md border px-3 py-1.5 text-sm ${actions.includes(a.id) ? "border-fg-2 text-fg" : "border-line text-fg-3"}`}
            >
              {a.label}
              {a.onchain ? " · on-chain" : ""}
            </button>
          ))}
          <span className="rounded-md border border-line px-3 py-1.5 text-sm text-fg-3 line-through">Withdraw</span>
        </div>

        <p className="label mt-6">Markets</p>
        <div className="mt-2 flex max-h-40 flex-wrap gap-2 overflow-y-auto">
          {markets.map((m) => (
            <button
              key={m.address}
              type="button"
              onClick={() => setPicked(toggle(picked, m.address))}
              className={`rounded-md border px-2.5 py-1.5 font-mono text-xs max-lg:min-h-9 ${picked.includes(m.address) ? "border-fg-2 text-fg" : "border-line text-fg-3"}`}
            >
              {m.symbol}
            </button>
          ))}
        </div>

        {"error" in draft ? <p className="mt-6 font-mono text-xs text-warn">{draft.error}</p> : null}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="btn-signal disabled:opacity-40" disabled={!("policy" in draft) || wrongChain} onClick={sign}>
            Sign policy
          </button>
          <button type="button" className="btn-ghost disabled:opacity-40" disabled={!signed} onClick={download}>
            Download policy.json
          </button>
        </div>
        <p className="mt-3 text-xs text-fg-3">
          The signed file is what the agent runs with (BLACKOUT_POLICY for the MCP server). Signing costs nothing and
          moves no funds.
        </p>
      </section>

      <section className="panel p-6">
        <p className="label">2 · Grant on-chain</p>
        {wrongChain ? <p className="mt-3 font-mono text-xs text-warn">Switch the wallet to chain {chainId}.</p> : null}
        {notOwner ? <p className="mt-3 font-mono text-xs text-warn">The connected wallet is not this AgentAccount&apos;s owner.</p> : null}
        {!escrow ? <p className="mt-3 font-mono text-xs text-warn">No T1 escrow deployed on chain {chainId}; nothing to grant against.</p> : null}

        {grant ? (
          <dl className="mt-4 space-y-2 font-mono text-xs text-fg-2">
            <div>
              <dt className="text-fg-3">policyHash</dt>
              <dd className="break-all">{grant.policyHash}</dd>
            </div>
            <div>
              <dt className="text-fg-3">calls</dt>
              <dd>{grant.calls.length ? grant.calls.map((c) => `${c.target.slice(0, 8)}…:${c.selector}`).join("  ") : "none (off-chain actions only)"}</dd>
            </div>
            <div>
              <dt className="text-fg-3">cap ({usd.symbol})</dt>
              <dd>
                {perTrade} per call · {daily} per day
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-4 text-sm text-fg-3">Sign a policy first. The grant is derived from it, so the two can never disagree.</p>
        )}

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="btn-signal disabled:opacity-40" disabled={!grant || !acct || notOwner || wrongChain || isPending} onClick={sendGrant}>
            grantSession
          </button>
          <button type="button" className="btn-ghost disabled:opacity-40" disabled={!acct || !key || notOwner || wrongChain || isPending} onClick={revoke}>
            Revoke
          </button>
        </div>

        <p className="label mt-8">Session on-chain</p>
        {session.data ? (
          <dl className="mt-2 space-y-1 font-mono text-xs text-fg-2">
            <div>epoch {String(session.data[2])}</div>
            <div>
              {Number(session.data[1]) > now
                ? `active until ${new Date(Number(session.data[1]) * 1000).toISOString().replace(".000Z", "Z")}`
                : "inactive"}
            </div>
            <div className="break-all">policyHash {session.data[3]}</div>
            {signed ? <div className={live ? "text-fg" : "text-warn"}>{live ? "matches the signed policy" : "does not match the signed policy"}</div> : null}
          </dl>
        ) : (
          <p className="mt-2 text-sm text-fg-3">Enter the account and agent key to read it.</p>
        )}
        {status ? <p className="mt-6 break-all font-mono text-xs text-fg-2">{status}</p> : null}
      </section>
    </div>
  );
}
