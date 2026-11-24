"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatUnits, getAddress, isAddress, parseAbi, parseUnits, type Address, type Hex } from "viem";
import { useAccount, useSignTypedData, useSwitchChain, useWriteContract } from "wagmi";
type ChainId = (typeof import("@/lib/wagmi").wagmiConfig)["chains"][number]["id"];
import type { BuiltTx, VaultRequest, VaultResponse } from "./vault.worker";

const VAULT_ABI = parseAbi([
  "struct Proof { bytes proof; bytes32 root; bytes32[2] nullifiers; bytes32[2] commitments; }",
  "struct ExtData { address recipient; int256 extAmount; address token; bytes encryptedOutput1; bytes encryptedOutput2; }",
  "function transact(Proof p, ExtData e)",
]);
const ERC20 = parseAbi(["function approve(address,uint256) returns (bool)"]);
// Same typed data as @blackout/shielded deriveShieldedKeys (keys.ts): one signature -> spend + viewing keys.
const DERIVE_TYPES = { DeriveShieldedKeys: [{ name: "owner", type: "address" }, { name: "purpose", type: "string" }] } as const;
const PURPOSE = "Derive my BLACKOUT shielded keys. Sign only on a BLACKOUT origin.";

type Asset = { address: Address; symbol: string; decimals: number; cap: string; balance: string; allowance: string };
type State = { vault: Address; head: number; assets: Asset[]; commitments: unknown[]; nullifiers: Hex[] };
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Op = "deposit" | "transfer" | "withdraw";
type Done = { title: string; hash: Hex; block?: number; gas?: string; url?: string; visible: string; proveMs?: number };

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-8)}`;
const OPS: { id: Op; label: string; visible: string }[] = [
  { id: "deposit", label: "Deposit", visible: "Amount and asset are public. The owner of the new note is not." },
  { id: "transfer", label: "Private transfer", visible: "Only nullifiers, commitments and ciphertexts. No amount, asset or sender." },
  { id: "withdraw", label: "Withdraw", visible: "Amount and recipient are public. Which note paid is not." },
];

/** Deposit / private transfer / withdraw from the connected wallet. Proofs are generated in a worker in this tab. */
export function VaultApp({ chainId }: { chainId: ChainId }) {
  const account = useAccount();
  const { switchChain } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const { writeContractAsync } = useWriteContract();
  const worker = useRef<Worker | null>(null);
  const seq = useRef(0);
  const [state, setState] = useState<State | null>(null);
  const [shieldedAddr, setShieldedAddr] = useState<Hex | null>(null);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [op, setOp] = useState<Op>("deposit");
  const [token, setToken] = useState<Address | "">("");
  const [amount, setAmount] = useState("0.1");
  const [toShielded, setToShielded] = useState("");
  const [toPublic, setToPublic] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [copied, setCopied] = useState(false);

  const owner = account.status === "connected" ? account.address : undefined;
  const wrongChain = account.status === "connected" && account.chainId !== chainId;

  const call = useCallback((req: DistOmit<VaultRequest, "id">, onPhase?: (p: string) => void) => {
    if (!worker.current) worker.current = new Worker(new URL("./vault.worker.ts", import.meta.url));
    const w = worker.current;
    const id = ++seq.current;
    return new Promise<VaultResponse>((resolve, reject) => {
      const h = (e: MessageEvent<VaultResponse>) => {
        if (e.data.id !== id) return;
        if (e.data.type === "phase") return onPhase?.(e.data.phase);
        w.removeEventListener("message", h);
        if (e.data.type === "error") reject(new Error(e.data.message));
        else resolve(e.data);
      };
      w.addEventListener("message", h);
      w.postMessage({ ...req, id });
    });
  }, []);

  useEffect(() => () => worker.current?.terminate(), []);

  const load = useCallback(async () => {
    const r = await fetch(`/api/shielded?chainId=${chainId}${owner ? `&owner=${owner}` : ""}`, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status === 404 ? "shielded vault not deployed on this chain" : "could not read the vault");
    const s = (await r.json()) as State;
    setState(s);
    setToken((t) => t || s.assets[0]?.address || "");
    return s;
  }, [chainId, owner]);

  const sync = useCallback(
    async (s?: State) => {
      const st = s ?? (await load());
      const res = await call({ type: "sync", events: { commitments: st.commitments as never, nullifiers: st.nullifiers }, assets: st.assets.map((a) => a.address) });
      if (res.type === "balances") setBalances(res.balances);
      return st;
    },
    [call, load],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the fetch resolves, not synchronously
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  // a new wallet means new shielded keys
  // eslint-disable-next-line react-hooks/set-state-in-effect -- reset per-wallet state when the account changes
  useEffect(() => { setShieldedAddr(null); setBalances({}); }, [owner]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setError("");
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof Error ? (e as { shortMessage?: string }).shortMessage ?? e.message.split("\n")[0]! : String(e);
      const full = e instanceof Error ? e.message : String(e);
      setError(
        /rejected|denied/i.test(msg)
          ? "Request rejected in the wallet."
          : /insufficient funds/i.test(full)
            ? `This wallet (${owner ? short(owner) : "connected"}) has no ETH for gas on this network. The connected wallet pays the gas even for withdrawals. Top it up at faucet.testnet.chain.robinhood.com, then try again; your shielded balance is unchanged.`
            : msg,
      );
    } finally {
      setBusy("");
    }
  };

  const unlock = () =>
    run("Waiting for signature", async () => {
      if (!owner) throw new Error("connect a wallet first");
      const signature = await signTypedDataAsync({
        domain: { name: "BLACKOUT Shielded", version: "1", chainId },
        types: DERIVE_TYPES,
        primaryType: "DeriveShieldedKeys",
        message: { owner, purpose: PURPOSE },
      });
      const res = await call({ type: "init", signature, address: owner });
      if (res.type === "ready") setShieldedAddr(res.shieldedAddress);
      setBusy("Scanning the vault for your notes");
      await sync();
    });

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

  const asset = state?.assets.find((a) => a.address === token);

  const submit = () =>
    run("Preparing", async () => {
      if (!state || !asset || !owner) throw new Error("connect and unlock first");
      const value = parseUnits(amount || "0", asset.decimals);
      if (value <= 0n) throw new Error("enter an amount");
      if (op === "deposit") {
        if (value > BigInt(asset.balance)) throw new Error(`wallet holds only ${formatUnits(BigInt(asset.balance), asset.decimals)} ${asset.symbol}`);
        if (value > BigInt(asset.cap)) throw new Error(`above the vault cap of ${formatUnits(BigInt(asset.cap), asset.decimals)} ${asset.symbol} per deposit`);
        if (BigInt(asset.allowance) < value) {
          setBusy(`Approve ${asset.symbol} in your wallet`);
          const ah = await writeContractAsync({ address: asset.address, abi: ERC20, functionName: "approve", args: [state.vault, value], chainId });
          setBusy("Waiting for approval to confirm");
          await waitTx(ah);
        }
      } else if (value > (balances[asset.address.toLowerCase()] ?? 0n)) {
        throw new Error(`shielded balance is ${formatUnits(balances[asset.address.toLowerCase()] ?? 0n, asset.decimals)} ${asset.symbol}`);
      }
      const SHIELDED = /^0x[0-9a-fA-F]{128}$/;
      let recipientShielded: Hex | undefined;
      let recipientPublic: Address | undefined;
      if (op === "transfer") {
        const v = toShielded.trim() || shieldedAddr || "";
        if (isAddress(v)) throw new Error("That is a public wallet address. A private transfer needs the recipient's shielded address (0x + 128 hex): they open /vault, click Unlock, then copy 'Your shielded address'.");
        if (!SHIELDED.test(v)) throw new Error("Recipient must be a shielded address (0x + 128 hex characters).");
        recipientShielded = v as Hex;
      } else if (op === "withdraw") {
        const v = toPublic.trim() || owner;
        if (SHIELDED.test(v)) throw new Error("That is a shielded address. Withdraw sends tokens to a public wallet address (0x + 40 hex), e.g. your MetaMask address. Leave it empty to withdraw to this wallet.");
        if (!isAddress(v)) throw new Error("Recipient must be a public wallet address (0x + 40 hex characters).");
        recipientPublic = getAddress(v);
      }
      setBusy("Syncing notes");
      const st = await sync();
      const res = await call(
        { type: "build", op, token: asset.address, amount: value, to: recipientShielded, recipient: recipientPublic, chainId, vault: st.vault },
        setBusy,
      );
      if (res.type !== "built") throw new Error("prover returned nothing");
      const tx: BuiltTx = res.tx;
      setBusy("Confirm the transaction in your wallet");
      const hash = await writeContractAsync({ address: st.vault, abi: VAULT_ABI, functionName: "transact", args: [tx.proof, tx.ext], chainId });
      setBusy("Waiting for confirmation on-chain");
      const r = await waitTx(hash);
      const amt = `${amount} ${asset.symbol}`;
      const title = op === "deposit" ? `Deposited ${amt} into the shielded vault` : op === "transfer" ? `Sent ${amt} privately` : `Withdrew ${amt} to a public wallet`;
      setDone({ title, hash, block: r.blockNumber, gas: r.gasUsed, url: r.url, visible: OPS.find((o) => o.id === op)!.visible, proveMs: tx.proveMs });
      await sync();
    });

  const field = "mt-1 w-full rounded-md border border-line bg-ink-950 px-3 py-2 font-mono text-sm text-fg outline-none focus:border-fg-2";
  const fmt = (v: bigint | string | undefined) => (asset && v !== undefined ? formatUnits(BigInt(v), asset.decimals) : "0");

  return (
    <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
      <section className="panel p-6">
        <p className="label">1 · Shielded account</p>
        {!owner ? (
          <p className="mt-4 text-sm text-fg-2">Connect a wallet in the header to use the vault.</p>
        ) : wrongChain ? (
          <button className="btn-signal mt-4" onClick={() => switchChain({ chainId })}>Switch to {chainId === 4663 ? "Robinhood Chain" : "Robinhood Chain Testnet"}</button>
        ) : !shieldedAddr ? (
          <div className="mt-4 space-y-3">
            <p className="text-sm text-fg-2">
              Sign once to derive your shielded keys. Free, no transaction. The keys stay in this tab and are re-derived from the same signature next time.
            </p>
            <button className="btn-signal" disabled={!!busy} onClick={unlock}>{busy || "Unlock shielded account"}</button>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div>
              <p className="font-mono text-xs text-fg-3">Your shielded address (share it to receive private transfers)</p>
              <button
                className="mt-1 break-all text-left font-mono text-xs text-fg-2 hover:text-fg"
                onClick={() => { void navigator.clipboard.writeText(shieldedAddr); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
              >
                {short(shieldedAddr)} <span className="text-celadon">{copied ? "copied" : "copy"}</span>
              </button>
            </div>
            <ul className="divide-y divide-line rounded-[10px] border border-line font-mono text-sm">
              {state?.assets.map((a) => (
                <li key={a.address} className="flex justify-between px-4 py-2.5">
                  <span className="text-fg">{a.symbol}</span>
                  <span className="text-fg-2">
                    <span className="text-celadon">{formatUnits(balances[a.address.toLowerCase()] ?? 0n, a.decimals)}</span> shielded ·{" "}
                    {formatUnits(BigInt(a.balance), a.decimals)} public
                  </span>
                </li>
              ))}
            </ul>
            <button className="font-mono text-xs text-fg-3 hover:text-fg" disabled={!!busy} onClick={() => run("Refreshing", async () => void (await sync()))}>
              refresh balances
            </button>
          </div>
        )}
      </section>

      <section className="panel p-6">
        <p className="label">2 · Move value</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {OPS.map((o) => (
            <button
              key={o.id}
              onClick={() => { setOp(o.id); setError(""); }}
              className={`rounded-md border px-3 py-1.5 font-mono text-xs ${op === o.id ? "border-celadon text-celadon" : "border-line text-fg-2 hover:text-fg"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-fg-2">
            Asset
            <select className={field} value={token} onChange={(e) => setToken(e.target.value as Address)}>
              {state?.assets.map((a) => <option key={a.address} value={a.address}>{a.symbol}</option>)}
            </select>
          </label>
          <label className="text-sm text-fg-2">
            Amount
            <input className={field} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          {op !== "deposit" && (
            <label className="text-sm text-fg-2 sm:col-span-2">
              {op === "transfer" ? "Recipient shielded address, 0x + 128 hex (empty = yourself)" : "Public wallet address, 0x + 40 hex (empty = this wallet)"}
              {op === "transfer" ? (
                <input key="to-shielded" className={field} placeholder="0x… shielded address (recipient: /vault → Unlock → copy)" value={toShielded} onChange={(e) => setToShielded(e.target.value.trim())} />
              ) : (
                <input key="to-public" className={field} placeholder={owner ?? "0x… wallet address"} value={toPublic} onChange={(e) => setToPublic(e.target.value.trim())} />
              )}
            </label>
          )}
        </div>
        <p className="mt-3 font-mono text-xs text-fg-3">
          {op === "deposit" ? `Wallet ${fmt(asset?.balance)} ${asset?.symbol ?? ""} · cap ${fmt(asset?.cap)} per deposit` : `Shielded ${fmt(asset ? balances[asset.address.toLowerCase()] : 0n)} ${asset?.symbol ?? ""}`}
        </p>
        <p className="mt-1 text-xs text-fg-3">On-chain: {OPS.find((o) => o.id === op)!.visible}</p>
        <button className="btn-signal mt-5 disabled:opacity-40" disabled={!shieldedAddr || !!busy} onClick={submit}>
          {busy || OPS.find((o) => o.id === op)!.label}
        </button>
        {error && <p role="alert" className="mt-4 border-l-2 border-danger pl-3 font-mono text-xs text-danger">{error}</p>}
      </section>

      {done && <ConfirmedModal done={done} onClose={() => setDone(null)} />}
    </div>
  );
}

function ConfirmedModal({ done, onClose }: { done: Done; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="tx-done" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="panel max-h-[90vh] w-full max-w-lg overflow-y-auto p-5 sm:p-7" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-celadon text-celadon">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
          </span>
          <div>
            <p className="label !text-celadon">Transaction confirmed</p>
            <h2 id="tx-done" className="display mt-1 text-xl">{done.title}</h2>
          </div>
        </div>
        <dl className="mt-6 divide-y divide-line rounded-[10px] border border-line font-mono text-xs">
          <Row k="Transaction" v={short(done.hash)} />
          {done.block !== undefined && <Row k="Block" v={done.block.toLocaleString("en-US")} />}
          {done.gas && <Row k="Gas used" v={Number(done.gas).toLocaleString("en-US")} />}
          {done.proveMs !== undefined && <Row k="Proof" v={`${done.proveMs.toLocaleString("en-US")} ms · in browser`} />}
          <Row k="Status" v="Success" good />
        </dl>
        <p className="mt-4 text-xs leading-relaxed text-pretty text-fg-2">{done.visible}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          {done.url && (
            <a className="btn-signal" href={done.url} target="_blank" rel="noreferrer">View on explorer ↗</a>
          )}
          <button className="btn-ghost" autoFocus onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function Row({ k, v, good }: { k: string; v: string; good?: boolean }) {
  return (
    <div className="flex justify-between gap-4 px-4 py-2.5">
      <dt className="text-fg-3">{k}</dt>
      <dd className={`text-right ${good ? "text-celadon" : "text-fg"}`}>{v}</dd>
    </div>
  );
}
