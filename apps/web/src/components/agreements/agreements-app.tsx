"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { decodeAbiParameters, erc20Abi, formatUnits, getAddress, isAddress, parseUnits, stringToHex, type Address, type Hex } from "viem";
import { useAccount, useSwitchChain, useWriteContract, useSendTransaction } from "wagmi";

type ChainId = (typeof import("@/lib/wagmi").wagmiConfig)["chains"][number]["id"];
type Param = { name: string; type: string; about: string };
type Template = { id: string; title: string; about: string; params: Param[]; available?: boolean };
type Asset = { address: Address; symbol: string; decimals: number };
type Step = { to: Address; data: Hex; summary: string };
type Agreement = { payer: Address; payee: Address; asset: Address; amount: string; deadline: number; salt: Hex; conditions: { module: Address; params: Hex }[] };
type Saved = { id: Hex; title: string; agreement: Agreement; createdAt: number };
type Status = { closed: boolean; registryStatus?: string; conditionsMet: boolean; conditions: { index: number; module: Address; met: boolean }[]; canFinalize: boolean; canRefund: boolean };
type Done = { title: string; hash: Hex; block?: number; gas?: string; url?: string; note: string };
type ZkSchema = { schemaId: string; label: string; predicate: string };
type ZkPassInfo = { available: boolean; status: string; condition?: Address; schemas: ZkSchema[] };
type ZkPassCondition = { type: "zkpass"; schemaId: string; subject: Address; maxAge: number };

const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;
const STORE = "blackout.agreements";
const load = (): Saved[] => {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "[]");
  } catch {
    return [];
  }
};

async function api<T>(chainId: number, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/v1${path}?chainId=${chainId}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? `API ${r.status}`);
  return j as T;
}

export function AgreementsApp({ chainId, assets, zkpass, conditionLabels = {} }: { chainId: ChainId; assets: Asset[]; zkpass?: ZkPassInfo; conditionLabels?: Record<string, string> }) {
  const account = useAccount();
  const { switchChain } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const owner = account.status === "connected" ? account.address : undefined;
  const wrongChain = account.status === "connected" && account.chainId !== chainId;

  const [templates, setTemplates] = useState<Template[]>([]);
  const [tid, setTid] = useState("arbiter_escrow");
  const [values, setValues] = useState<Record<string, string>>({});
  const [payee, setPayee] = useState("");
  const [asset, setAsset] = useState<Address>(assets[0]?.address ?? ("0x" as Address));
  const [amount, setAmount] = useState("0.01");
  const [hours, setHours] = useState("24");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [status, setStatus] = useState<Record<string, Status | string>>({});
  const [vest, setVest] = useState({ firstUnlock: "", tranches: "4", intervalDays: "30", claimDays: "30" });
  const [proof, setProof] = useState({ on: false, schemaId: zkpass?.schemas[0]?.schemaId ?? "", subject: "", maxAge: "60" });
  const vesting = tid === "vesting";
  const proofSchema = zkpass?.schemas.find((s) => s.schemaId === proof.schemaId);
  const proofSubject = proof.subject.trim() || owner || "";

  useEffect(() => {
    api<{ templates: Template[] }>(chainId, "GET", "/agreements/templates")
      .then((r) => setTemplates(r.templates.filter((t) => t.available !== false)))
      .catch((e: Error) => setError(e.message));
    setSaved(load()); // eslint-disable-line react-hooks/set-state-in-effect
  }, [chainId]);

  const tpl = templates.find((t) => t.id === tid);
  const meta = useMemo(() => assets.find((a) => a.address === asset), [assets, asset]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setError("");
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      const m = e instanceof Error ? ((e as { shortMessage?: string }).shortMessage ?? e.message.split("\n")[0]!) : String(e);
      setError(/rejected|denied/i.test(m) ? "Request rejected in the wallet." : /insufficient funds/i.test(m) ? "This wallet has no ETH for gas on this network." : m);
    } finally {
      setBusy("");
    }
  };

  const waitTx = async (hash: Hex) => {
    for (let i = 0; i < 90; i++) {
      const r = await fetch(`/api/shielded?chainId=${chainId}&tx=${hash}`, { cache: "no-store" }).then((x) => x.json()).catch(() => null);
      const t = r?.tx as { status: string; blockNumber: number; gasUsed: string; url?: string } | null | undefined;
      if (t) {
        if (t.status !== "success") throw new Error(`transaction reverted (${short(hash)})`);
        return t;
      }
      await new Promise((res) => setTimeout(res, 2000));
    }
    throw new Error("transaction not confirmed after 3 minutes");
  };
  const send = (s: Step) => sendTransactionAsync({ to: s.to, data: s.data, chainId });

  const zkpassCondition = (): ZkPassCondition => {
    if (!zkpass?.available) throw new Error(`the zkPass proof condition is ${(zkpass?.status ?? "not configured").toLowerCase()} on this chain`);
    if (!proofSchema) throw new Error("choose a zkPass schema");
    if (!isAddress(proofSubject)) throw new Error("proof subject must be a wallet address (0x + 40 hex)");
    const minutes = Number(proof.maxAge);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) throw new Error("max proof age must be 1 to 10080 minutes");
    return { type: "zkpass", schemaId: proofSchema.schemaId, subject: getAddress(proofSubject), maxAge: minutes * 60 };
  };

  const refresh = useCallback(
    async (list: Saved[]) => {
      const out: Record<string, Status | string> = {};
      await Promise.all(
        list.map(async (s) => {
          try {
            out[s.id] = await api<Status>(chainId, "POST", `/agreements/${s.id}/status`, { agreement: s.agreement });
          } catch (e) {
            out[s.id] = (e as Error).message;
          }
        }),
      );
      setStatus(out);
    },
    [chainId],
  );
  useEffect(() => {
    // async fetch: setState happens after the network round trip, not synchronously in the effect
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved.length) void refresh(saved);
  }, [saved, refresh]);

  const create = () =>
    run("Preparing", async () => {
      if (!owner || !meta || !tpl) throw new Error("connect a wallet first");
      if (!isAddress(payee)) throw new Error("payee must be a public wallet address (0x + 40 hex)");
      const params: Record<string, unknown> = {};
      for (const p of tpl.params) {
        const v = (values[p.name] ?? "").trim();
        if (!v) throw new Error(`${p.name} is required`);
        params[p.name] = p.type === "address[]" ? v.split(/[\s,]+/).filter(Boolean) : p.type === "uint" ? (/^\d{16,}$/.test(v.trim()) ? v.trim() : Number(v)) : p.type === "unix" ? Math.floor(new Date(v).getTime() / 1000) || Number(v) : v;
      }
      const value = parseUnits(amount || "0", meta.decimals);
      const deadline = Math.floor(Date.now() / 1000) + Math.round(Number(hours) * 3600);
      const extraConditions = proof.on ? [zkpassCondition()] : [];
      const p = await api<{ agreement: Agreement; termsHash: Hex; steps: Step[]; engine: Address }>(chainId, "POST", "/agreements", { template: tid, params, ...(extraConditions.length ? { extraConditions } : {}), payer: owner, payee, asset, amount: value.toString(), deadline });
      setBusy(`Approve ${meta.symbol} in your wallet`);
      await waitTx(await writeContractAsync({ address: asset, abi: erc20Abi, functionName: "approve", args: [p.engine, value], chainId }));
      setBusy("Confirm the agreement in your wallet");
      const hash = await send(p.steps[1]!);
      setBusy("Waiting for confirmation on-chain");
      const r = await waitTx(hash);
      const rc = await fetch(`/api/agreements/created?chainId=${chainId}&tx=${hash}`, { cache: "no-store" }).then((x) => x.json());
      const id = rc?.id as Hex | undefined;
      if (!id) throw new Error("created, but the agreement id was not found in the receipt");
      const next = [{ id, title: tpl.title, agreement: p.agreement, createdAt: Date.now() }, ...load()];
      localStorage.setItem(STORE, JSON.stringify(next));
      setSaved(next);
      setDone({ title: `Locked ${amount} ${meta.symbol} · ${tpl.title}`, hash, block: r.blockNumber, gas: r.gasUsed, url: r.url, note: `Agreement ${short(id)}. Released to ${short(payee)} when its conditions hold; refundable to you after the deadline.` });
    });

  const createVesting = () =>
    run("Preparing", async () => {
      if (!owner || !meta) throw new Error("connect a wallet first");
      if (!isAddress(payee)) throw new Error("payee must be a public wallet address (0x + 40 hex)");
      const firstUnlock = Math.floor(new Date(vest.firstUnlock).getTime() / 1000);
      if (!firstUnlock) throw new Error("first unlock is required");
      const n = Number(vest.tranches);
      const value = parseUnits(amount || "0", meta.decimals);
      const v = await api<{ total: string; tranches: { unlockAt: number; amount: string; agreement: Agreement }[]; steps: Step[]; engine: Address }>(chainId, "POST", "/agreements/vesting", {
        payer: owner, payee, asset, amount: value.toString(), firstUnlock, tranches: n,
        interval: Math.round(Number(vest.intervalDays) * 86400), claimWindow: Math.round(Number(vest.claimDays) * 86400),
      });
      setBusy(`Approve ${amount} ${meta.symbol} in your wallet`);
      await waitTx(await writeContractAsync({ address: asset, abi: erc20Abi, functionName: "approve", args: [v.engine, BigInt(v.total)], chainId }));
      let list = load();
      let last: { hash: Hex; r: Awaited<ReturnType<typeof waitTx>> } | undefined;
      for (let i = 0; i < v.tranches.length; i++) {
        setBusy(`Confirm tranche ${i + 1} of ${n} in your wallet`);
        const hash = await send(v.steps[i + 1]!);
        setBusy(`Waiting for tranche ${i + 1} on-chain`);
        const r = await waitTx(hash);
        const rc = await fetch(`/api/agreements/created?chainId=${chainId}&tx=${hash}`, { cache: "no-store" }).then((x) => x.json());
        const id = rc?.id as Hex | undefined;
        if (!id) throw new Error(`tranche ${i + 1} created, but its id was not found in the receipt`);
        const t = v.tranches[i]!;
        list = [{ id, title: `Vesting ${i + 1}/${n} · ${new Date(t.unlockAt * 1000).toLocaleDateString()}`, agreement: t.agreement, createdAt: Date.now() }, ...list];
        localStorage.setItem(STORE, JSON.stringify(list));
        setSaved(list);
        last = { hash, r };
      }
      setDone({ title: `Vesting ${amount} ${meta.symbol} in ${n} tranches`, hash: last!.hash, block: last!.r.blockNumber, gas: last!.r.gasUsed, url: last!.r.url, note: `Each tranche is released to ${short(payee)} from its unlock date (anyone can trigger it). An unclaimed tranche is refundable to you ${vest.claimDays} days after it unlocks. Not revocable: you cannot take back an unvested tranche early.` });
    });

  const act = (s: Saved, kind: "attest" | "object" | "finalize" | "refund") =>
    run(kind, async () => {
      if (!owner) throw new Error("connect a wallet first");
      const tx = await api<Step>(chainId, "POST", `/agreements/${s.id}/${kind}`, kind === "attest" || kind === "object" ? { from: owner } : { agreement: s.agreement, from: owner });
      setBusy("Confirm in your wallet");
      const hash = await send(tx);
      setBusy("Waiting for confirmation on-chain");
      const r = await waitTx(hash);
      const sym = assets.find((a) => a.address.toLowerCase() === s.agreement.asset.toLowerCase());
      const amt = sym ? `${formatUnits(BigInt(s.agreement.amount), sym.decimals)} ${sym.symbol}` : `${s.agreement.amount} units`;
      const title = kind === "attest" ? "Confirmation recorded" : kind === "object" ? "Objection recorded" : kind === "finalize" ? `Released ${amt} to the payee` : `Refunded ${amt} to the payer`;
      setDone({ title, hash, block: r.blockNumber, gas: r.gasUsed, url: r.url, note: tx.summary });
      await refresh(saved);
    });

  const field = "mt-1 w-full rounded-md border border-line bg-ink-950 px-3 py-2 font-mono text-sm text-fg outline-none focus:border-fg-2";

  return (
    <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
      <section className="panel p-6">
        <p className="label">1 · New agreement</p>
        {!owner ? (
          <p className="mt-4 text-sm text-fg-2">Connect a wallet in the header.</p>
        ) : wrongChain ? (
          <button className="btn-signal mt-4" onClick={() => switchChain({ chainId })}>Switch to {chainId === 4663 ? "Robinhood Chain" : "Robinhood Chain Testnet"}</button>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          {templates.map((t) => (
            <button key={t.id} onClick={() => { setTid(t.id); setError(""); }} className={`rounded-md border px-3 py-1.5 font-mono text-xs ${tid === t.id ? "border-celadon text-celadon" : "border-line text-fg-2 hover:text-fg"}`}>
              {t.title}
            </button>
          ))}
          <button onClick={() => { setTid("vesting"); setError(""); }} className={`rounded-md border px-3 py-1.5 font-mono text-xs ${vesting ? "border-celadon text-celadon" : "border-line text-fg-2 hover:text-fg"}`}>
            Vesting
          </button>
        </div>
        {vesting ? (
          <p className="mt-3 text-sm text-fg-2">Split the amount into time-locked tranches, one approve then one transaction per tranche. Each tranche pays the payee from its unlock date. Not revocable.</p>
        ) : (
          tpl && <p className="mt-3 text-sm text-fg-2">{tpl.about}</p>
        )}
        {!vesting && (
          <div className="mt-5 rounded-[10px] border border-line">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <p className="label">Conditions</p>
              <button
                type="button"
                aria-pressed={proof.on}
                onClick={() => setProof({ ...proof, on: !proof.on })}
                className={`rounded-md border px-3 py-1.5 font-mono text-xs ${proof.on ? "border-celadon text-celadon" : "border-line text-fg-2 hover:text-fg"}`}
              >
                {proof.on ? "− Private proof" : "+ Private proof"}
              </button>
            </div>
            <div className="px-4 py-3">
              <p className="font-mono text-[11px] text-fg-3">{tpl?.title ?? "Template"} · rule set by the chosen template</p>
              {proof.on && (
                <div className="mt-3 space-y-3 border-t border-line pt-3">
                  {!zkpass?.available ? (
                    <div className="rounded border border-warn/40 bg-warn/5 px-3 py-2">
                      <p className="font-mono text-[11px] text-warn">zkPass proof condition: {zkpass?.status ?? "NOT CONFIGURED"}</p>
                      <p className="mt-1 text-xs text-fg-2">
                        {zkpass?.status === "PENDING ALLOW-LIST"
                          ? "The contract is deployed but not allow-listed in SettlementFactory yet."
                          : "Deploy ZkPassProofCondition on this chain before adding a private proof gate."}
                      </p>
                    </div>
                  ) : zkpass.schemas.length === 0 ? (
                    <p className="rounded border border-warn/40 bg-warn/5 px-3 py-2 font-mono text-[11px] text-warn">
                      No zkPass schema configured. Set BLACKOUT_ZKPASS_SCHEMAS on the server.
                    </p>
                  ) : (
                    <>
                      <div className="flex items-baseline justify-between gap-2 font-mono text-[11px]">
                        <span className="uppercase tracking-wider text-fg-3">Provider</span>
                        <span className="text-fg-2">zkPass · TransGate</span>
                      </div>
                      <label className="block text-sm text-fg-2">
                        Schema
                        <select className={field} value={proof.schemaId} onChange={(e) => setProof({ ...proof, schemaId: e.target.value })}>
                          {zkpass.schemas.map((s) => (
                            <option key={s.schemaId} value={s.schemaId}>{s.label}</option>
                          ))}
                        </select>
                      </label>
                      <div className="flex items-baseline justify-between gap-2 font-mono text-[11px]">
                        <span className="uppercase tracking-wider text-fg-3">Requirement</span>
                        <span className="text-right text-fg-2">{proofSchema?.predicate ?? "—"}</span>
                      </div>
                      <label className="block text-sm text-fg-2">
                        Proof subject (wallet the proof is bound to)
                        <input className={field} placeholder={owner ? `defaults to ${short(owner)}` : "0x…"} value={proof.subject} onChange={(e) => setProof({ ...proof, subject: e.target.value.trim() })} />
                      </label>
                      <label className="block text-sm text-fg-2">
                        Max proof age (minutes)
                        <input className={field} inputMode="numeric" value={proof.maxAge} onChange={(e) => setProof({ ...proof, maxAge: e.target.value })} />
                      </label>
                      <div className="flex items-baseline justify-between gap-2 font-mono text-[11px]">
                        <span className="uppercase tracking-wider text-fg-3">One-time use</span>
                        <span className="text-celadon">Enabled · task id registers once</span>
                      </div>
                      <p className="text-xs leading-relaxed text-fg-3">
                        The agreement only releases while a valid {proofSchema?.label ?? "zkPass"} proof exists for{" "}
                        {isAddress(proofSubject) ? short(proofSubject) : "the subject"}, at most {proof.maxAge || "0"} minutes old. Raw data is never
                        stored on chain.
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-fg-2 sm:col-span-2">
            Payee (public wallet, 0x + 40 hex)
            <input className={field} placeholder="0x…" value={payee} onChange={(e) => setPayee(e.target.value.trim())} />
          </label>
          {vesting && (
            <>
              <label className="text-sm text-fg-2 sm:col-span-2">
                First unlock
                <input className={field} type="datetime-local" value={vest.firstUnlock} onChange={(e) => setVest({ ...vest, firstUnlock: e.target.value })} />
              </label>
              <label className="text-sm text-fg-2">
                Tranches (1–24)
                <input className={field} inputMode="numeric" value={vest.tranches} onChange={(e) => setVest({ ...vest, tranches: e.target.value })} />
              </label>
              <label className="text-sm text-fg-2">
                Every (days)
                <input className={field} inputMode="decimal" value={vest.intervalDays} onChange={(e) => setVest({ ...vest, intervalDays: e.target.value })} />
              </label>
              <label className="text-sm text-fg-2">
                Claim window (days)
                <input className={field} inputMode="decimal" value={vest.claimDays} onChange={(e) => setVest({ ...vest, claimDays: e.target.value })} />
              </label>
            </>
          )}
          {!vesting && tpl?.params.map((p) => (
            <label key={p.name} className="text-sm text-fg-2 sm:col-span-2">
              <span className="capitalize">{p.name}</span> · {p.about}
              <input
                className={field}
                type={p.type === "unix" ? "datetime-local" : "text"}
                placeholder={p.type === "address[]" ? "0x…, 0x…, 0x…" : p.type === "uint" ? "2" : p.type === "bytes32" ? "0x… settlement id" : "0x…"}
                value={values[p.name] ?? ""}
                onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}
              />
            </label>
          ))}
          <label className="text-sm text-fg-2">
            Asset
            <select className={field} value={asset} onChange={(e) => setAsset(e.target.value as Address)}>
              {assets.map((a) => <option key={a.address} value={a.address}>{a.symbol}</option>)}
            </select>
          </label>
          <label className="text-sm text-fg-2">
            Amount
            <input className={field} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          {!vesting && (
            <label className="text-sm text-fg-2">
              Refundable after (hours)
              <input className={field} inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} />
            </label>
          )}
        </div>
        <p className="mt-3 text-xs text-fg-3">On-chain: payer, payee, asset, amount and conditions are public calldata. Funds sit in AgreementEngine, not with BLACKOUT.</p>
        <button className="btn-signal mt-5 disabled:opacity-40" disabled={!owner || wrongChain || !!busy} onClick={vesting ? createVesting : create}>
          {busy || (vesting ? "Lock vesting" : "Lock funds")}
        </button>
        {error && <p role="alert" className="mt-4 border-l-2 border-danger pl-3 font-mono text-xs text-danger">{error}</p>}
      </section>

      <section className="panel p-6">
        <div className="flex items-center justify-between">
          <p className="label">2 · Your agreements (this browser)</p>
          {saved.length > 0 && <button className="font-mono text-xs text-fg-3 hover:text-fg" onClick={() => refresh(saved)}>refresh</button>}
        </div>
        {saved.length === 0 ? (
          <p className="mt-4 text-sm text-fg-2">None yet. Agreements you create here are listed with live condition checks.</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {saved.map((s) => {
              const st = status[s.id];
              const ok = typeof st === "object" ? st : undefined;
              const zcIndex = zkpass?.condition
                ? s.agreement.conditions.findIndex((c) => c.module.toLowerCase() === zkpass.condition!.toLowerCase())
                : -1;
              let zreq: { label: string; predicate: string; subject: string; maxAge: number; met: boolean } | undefined;
              if (zcIndex >= 0) {
                try {
                  const [sid, subject, maxAge] = decodeAbiParameters(
                    [{ type: "bytes32" }, { type: "address" }, { type: "uint64" }],
                    s.agreement.conditions[zcIndex]!.params,
                  );
                  const schema = zkpass?.schemas.find((x) => stringToHex(x.schemaId, { size: 32 }).toLowerCase() === sid.toLowerCase());
                  zreq = {
                    label: schema?.label ?? "configured schema",
                    predicate: schema?.predicate ?? "schema assertion",
                    subject,
                    maxAge: Number(maxAge),
                    met: ok?.conditions.find((c) => c.index === zcIndex)?.met ?? false,
                  };
                } catch {
                  zreq = undefined;
                }
              }
              return (
                <li key={s.id} className="rounded-[10px] border border-line p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-fg">{s.title} · {short(s.id)}</span>
                    <span className={`font-mono text-[11px] ${ok?.closed ? "text-fg-3" : ok?.conditionsMet ? "text-celadon" : "text-warn"}`}>
                      {ok ? (ok.closed ? ok.registryStatus : ok.conditionsMet ? "READY" : "WAITING") : typeof st === "string" ? st : "…"}
                    </span>
                  </div>
                  {ok && (
                    <div className="mt-2">
                      <ul className="space-y-1">
                        {ok.conditions.map((c) => (
                          <li key={c.index} className="flex items-center justify-between gap-3 font-mono text-[11px]">
                            <span className="text-fg-3">{conditionLabels[c.module.toLowerCase()] ?? `Condition ${c.index + 1}`}</span>
                            <span className={c.met ? "text-celadon" : "text-warn"}>{c.met ? "VERIFIED" : "WAITING"}</span>
                          </li>
                        ))}
                      </ul>
                      {zreq && (
                        <dl className="mt-3 rounded border border-line px-3 py-2 font-mono text-[11px]" data-testid="agreement-proof">
                          {(
                            [
                              ["Private proof", "zkPass · zkTLS"],
                              ["Schema", zreq.label],
                              ["Condition", zreq.predicate],
                              ["Subject", short(zreq.subject)],
                              ["Max age", `${zreq.maxAge}s`],
                              ["Status", zreq.met ? "VERIFIED" : "WAITING"],
                              ["Raw data", "NOT DISCLOSED"],
                            ] as const
                          ).map(([k, v]) => (
                            <div key={k} className="flex flex-wrap items-baseline justify-between gap-2 py-0.5">
                              <dt className="text-fg-3">{k}</dt>
                              <dd className={v === "VERIFIED" || v === "NOT DISCLOSED" ? "text-celadon" : k === "Status" ? "text-warn" : "text-fg-2"}>{v}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      <p className="mt-1 font-mono text-[11px] text-fg-3">deadline {new Date(s.agreement.deadline * 1000).toLocaleString()}</p>
                    </div>
                  )}
                  {ok && !ok.closed && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {s.title.startsWith("Vesting") ? null : s.title.startsWith("Optimistic") ? (
                        <button className="btn-ghost !px-3 !py-1 text-xs" disabled={!!busy} onClick={() => act(s, "object")}>Object</button>
                      ) : (
                        <button className="btn-ghost !px-3 !py-1 text-xs" disabled={!!busy} onClick={() => act(s, "attest")}>Confirm as me</button>
                      )}
                      {ok.canFinalize && <button className="btn-signal !px-3 !py-1 text-xs" disabled={!!busy} onClick={() => act(s, "finalize")}>Release to payee</button>}
                      {ok.canRefund && <button className="btn-ghost !px-3 !py-1 text-xs" disabled={!!busy} onClick={() => act(s, "refund")}>Refund payer</button>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {done && <Confirmed done={done} onClose={() => setDone(null)} />}
    </div>
  );
}

function Confirmed({ done, onClose }: { done: Done; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ag-done" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="panel max-h-[90vh] w-full max-w-lg overflow-y-auto p-5 sm:p-7" onClick={(e) => e.stopPropagation()}>
        <p className="label !text-celadon">Transaction confirmed</p>
        <h2 id="ag-done" className="display mt-1 text-xl">{done.title}</h2>
        <dl className="mt-6 divide-y divide-line rounded-[10px] border border-line font-mono text-xs">
          <div className="flex justify-between gap-4 px-4 py-2.5"><dt className="text-fg-3">Transaction</dt><dd className="text-fg">{short(done.hash)}</dd></div>
          {done.block !== undefined && <div className="flex justify-between gap-4 px-4 py-2.5"><dt className="text-fg-3">Block</dt><dd className="text-fg">{done.block.toLocaleString("en-US")}</dd></div>}
          {done.gas && <div className="flex justify-between gap-4 px-4 py-2.5"><dt className="text-fg-3">Gas used</dt><dd className="text-fg">{Number(done.gas).toLocaleString("en-US")}</dd></div>}
          <div className="flex justify-between gap-4 px-4 py-2.5"><dt className="text-fg-3">Status</dt><dd className="text-celadon">Success</dd></div>
        </dl>
        <p className="mt-4 text-xs leading-relaxed text-pretty text-fg-2">{done.note}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          {done.url && <a className="btn-signal" href={done.url} target="_blank" rel="noreferrer">View on explorer ↗</a>}
          <button className="btn-ghost" autoFocus onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
