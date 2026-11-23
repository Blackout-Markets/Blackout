"use client";

import {
  acceptRequest,
  buildCounter,
  buildQuote,
  buildRevision,
  buildRfq,
  cancelRequest,
  checkQuote,
  deriveCoordinationKey,
  keyRequest,
  openCounter,
  openInvitation,
  openQuote,
  readRequest,
  termsFor,
  type CoordinationKeyPair,
  type InboxItem,
  type ReadRequest,
  type RfqBody,
  type Signer,
} from "@blackout/private-rfq";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatUnits, getAddress, isAddress, parseUnits, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { useAccount, useSignTypedData } from "wagmi";

export type DeskMarket = { symbol: string; name: string; address: Address; decimals: number };
export type DeskAsset = { symbol: string; address: Address; decimals: number };

type Props = { chainId: number; markets: DeskMarket[]; settlement: DeskAsset; allowTestWallet: boolean };

const READ_REUSE = 240; // relay accepts a signed read for 300 s; re-sign a bit earlier
const nowSec = () => Math.floor(Date.now() / 1000);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

async function api<T>(action: string, body: unknown): Promise<T> {
  const r = await fetch(`/api/coordination/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(j.error ?? `relay ${r.status}`);
  return j as T;
}

async function lookupKey(owner: Address): Promise<Hex | undefined> {
  const r = await fetch(`/api/coordination/key?owner=${owner}`, { cache: "no-store" });
  if (!r.ok) return undefined;
  return ((await r.json()) as { publicKey: Hex }).publicKey;
}

/** Maker-only plaintext (size, limit, salts). Tab-local: never sent to the relay, gone when the tab closes. */
function loadBodies(): Record<string, RfqBody> {
  try {
    return JSON.parse(sessionStorage.getItem("blackout.rfq-bodies") ?? "{}");
  } catch {
    return {};
  }
}
function saveBody(b: RfqBody) {
  sessionStorage.setItem("blackout.rfq-bodies", JSON.stringify({ ...loadBodies(), [b.rfqId.toLowerCase()]: b }));
}

export function CoordinationDesk({ chainId, markets, settlement, allowTestWallet }: Props) {
  const account = useAccount();
  const { signTypedDataAsync } = useSignTypedData();
  const [testAcct, setTestAcct] = useState<ReturnType<typeof privateKeyToAccount> | null>(null);

  const signer: Signer | null = useMemo(() => {
    if (testAcct) return { address: testAcct.address, signTypedData: (a) => testAcct.signTypedData(a as never) };
    if (account.status === "connected" && account.address && account.chainId === chainId) {
      const address = account.address;
      return {
        address,
        signTypedData: (a) =>
          signTypedDataAsync({ ...a, account: address } as Parameters<typeof signTypedDataAsync>[0]),
      };
    }
    return null;
  }, [testAcct, account.status, account.address, account.chainId, chainId, signTypedDataAsync]);

  const identity = (
    <Identity
      signer={signer}
      testWallet={!!testAcct}
      allowTestWallet={allowTestWallet}
      chainId={chainId}
      wrongChain={account.status === "connected" && account.chainId !== chainId}
      onTestWallet={() => setTestAcct(testAcct ? null : privateKeyToAccount(generatePrivateKey()))}
    />
  );
  // Keyed by address: a new identity starts with a locked inbox and no cached reads.
  return (
    <Workspace
      key={signer?.address ?? "none"}
      signer={signer}
      identity={identity}
      chainId={chainId}
      markets={markets}
      settlement={settlement}
    />
  );
}

function Workspace({
  signer,
  identity,
  chainId,
  markets,
  settlement,
}: {
  signer: Signer | null;
  identity: React.ReactNode;
  chainId: number;
  markets: DeskMarket[];
  settlement: DeskAsset;
}) {
  const [key, setKey] = useState<CoordinationKeyPair | null>(null);
  const [read, setRead] = useState<ReadRequest | null>(null);
  const [items, setItems] = useState<InboxItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, []);

  const refresh = useCallback(
    async (forceSign = false) => {
      if (!signer) return;
      let r = read;
      if (forceSign || !r || nowSec() - r.issuedAt > READ_REUSE) {
        r = await readRequest(signer, chainId);
        setRead(r);
      }
      setItems(await api<InboxItem[]>("inbox", r));
    },
    [signer, read, chainId],
  );

  // Poll only while the signed read is still fresh, so a real wallet is never prompted in the background.
  useEffect(() => {
    if (!read || !signer) return;
    const id = setInterval(() => {
      if (document.visibilityState !== "visible" || nowSec() - read.issuedAt > READ_REUSE) return;
      api<InboxItem[]>("inbox", read).then(setItems, () => {});
    }, 4000);
    return () => clearInterval(id);
  }, [read, signer]);

  const unlock = () =>
    run("unlock", async () => {
      if (!signer) return;
      const k = await deriveCoordinationKey(signer, chainId);
      await api("key", await keyRequest(signer, chainId, k));
      setKey(k);
      const r = await readRequest(signer, chainId);
      setRead(r);
      setItems(await api<InboxItem[]>("inbox", r));
    });

  const readStale = !read || nowSec() - read.issuedAt > READ_REUSE;

  return (
    <div className="mt-10 grid gap-px overflow-hidden rounded-[14px] border border-line bg-line lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <section className="min-w-0 bg-ink-925 p-6 sm:p-8">
        <p className="label">01 · Identity</p>
        {identity}
        <div className="mt-6 border-t border-line pt-6">
          {key ? (
            <p className="font-mono text-xs text-fg-2">
              Inbox key <span className="text-fg">{short(key.publicKey)}</span> registered. Derived from your signature,
              held in this tab only.
            </p>
          ) : (
            <button className="btn-signal" disabled={!signer || !!busy} onClick={unlock}>
              {busy === "unlock" ? "Waiting for signature" : "Unlock private inbox"}
            </button>
          )}
        </div>

        <div className="mt-10 border-t border-line pt-6">
          <p className="label">02 · New request</p>
          <Composer
            markets={markets}
            settlement={settlement}
            disabled={!signer || !key || !!busy}
            busy={busy === "rfq"}
            onSubmit={(n) =>
              run("rfq", async () => {
                if (!signer) return;
                const invitees = [];
                for (const a of n.invitees) {
                  const pk = await lookupKey(a);
                  if (!pk) throw new Error(`${short(a)} has not unlocked a private inbox yet`);
                  invitees.push({ address: a, publicKey: pk });
                }
                const { request, body } = await buildRfq(signer, chainId, {
                  market: n.market.address,
                  side: n.side,
                  size: n.size,
                  limitPayAmount: n.limit,
                  settlementAsset: settlement.address,
                  ttlSeconds: n.ttlMinutes * 60,
                  invitees,
                });
                await api("rfq", request);
                saveBody(body);
                await refresh();
              })
            }
          />
        </div>
      </section>

      <section className="min-w-0 bg-ink-925 p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="label">03 · Inbox</p>
          {key && (
            <button
              className="font-mono text-xs text-fg-2 underline-offset-4 hover:text-fg hover:underline"
              disabled={!!busy}
              onClick={() => run("read", () => refresh(readStale))}
            >
              {busy === "read" ? "Reading" : readStale ? "Sign and refresh" : "Refresh"}
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="mt-4 border-l-2 border-danger pl-3 font-mono text-xs text-danger">
            {error}
          </p>
        )}
        {!key ? (
          <p className="mt-6 max-w-md text-sm text-fg-2">
            Requests and quotes addressed to you appear here after you unlock your inbox. The relay only returns them to
            a signed read from your address.
          </p>
        ) : items.length === 0 ? (
          <p className="mt-6 text-sm text-fg-2">Nothing addressed to {signer ? short(signer.address) : "you"} yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {[...items]
              .sort((a, b) => b.rfq.createdAt - a.rfq.createdAt)
              .map((it) => (
                <InboxRow
                  key={it.rfq.id}
                  item={it}
                  me={signer!.address}
                  myKey={key}
                  markets={markets}
                  settlement={settlement}
                  busy={!!busy}
                  onQuote={(pay) =>
                    run("quote", async () => {
                      const body = openInvitation(key, signer!.address, it);
                      const terms = termsFor(it.rfq, BigInt(body.size), signer!.address, pay, nowSec() + 3600);
                      if (!it.makerKey) throw new Error("maker has no inbox key");
                      await api(
                        "quote",
                        await buildQuote(signer!, chainId, it.rfq, it.makerKey, terms, it.rfq.expiresAt),
                      );
                      await refresh();
                    })
                  }
                  onCounter={(quoteId, pay) =>
                    run("counter", async () => {
                      const q = it.quotes.find((x) => x.quoteId.toLowerCase() === quoteId.toLowerCase());
                      if (!q) throw new Error("quote not found");
                      const quoterKey = await lookupKey(q.sender as Address);
                      if (!quoterKey) throw new Error("quoter has no inbox key");
                      const { request } = await buildCounter(signer!, chainId, q, quoterKey, pay, Math.min(it.rfq.expiresAt, nowSec() + 600));
                      await api("counter", request);
                      await refresh();
                    })
                  }
                  onRevise={(replaces, pay) =>
                    run("revise", async () => {
                      const body = openInvitation(key, signer!.address, it);
                      const terms = termsFor(it.rfq, BigInt(body.size), signer!.address, pay, nowSec() + 3600);
                      if (!it.makerKey) throw new Error("maker has no inbox key");
                      await api("revise", await buildRevision(signer!, chainId, it.rfq, it.makerKey, replaces, terms, it.rfq.expiresAt));
                      await refresh();
                    })
                  }
                  onAccept={(quoteId, termsHash) =>
                    run("accept", async () => {
                      await api("accept", await acceptRequest(signer!, chainId, it.rfq.id as Hex, quoteId, termsHash));
                      await refresh();
                    })
                  }
                  onCancel={() =>
                    run("cancel", async () => {
                      await api("cancel", await cancelRequest(signer!, chainId, it.rfq.id as Hex));
                      await refresh();
                    })
                  }
                />
              ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Identity({
  signer,
  testWallet,
  allowTestWallet,
  chainId,
  wrongChain,
  onTestWallet,
}: {
  signer: Signer | null;
  testWallet: boolean;
  allowTestWallet: boolean;
  chainId: number;
  wrongChain: boolean;
  onTestWallet: () => void;
}) {
  return (
    <div className="mt-4 space-y-3">
      <p className="break-all font-mono text-sm text-fg">
        {signer ? signer.address : wrongChain ? `Switch your wallet to ${chainId}` : "Connect a wallet in the header"}
      </p>
      {testWallet && (
        <p className="font-mono text-xs text-warn">
          Test wallet: random key generated in this tab, never funded, gone on reload. Open a second tab for a
          counterparty.
        </p>
      )}
      {allowTestWallet && (
        <button
          className="font-mono text-xs text-fg-2 underline-offset-4 hover:text-fg hover:underline"
          onClick={onTestWallet}
        >
          {testWallet ? "Use connected wallet instead" : "Use a throwaway test wallet (dev only)"}
        </button>
      )}
    </div>
  );
}

type Draft = {
  market: DeskMarket;
  side: "BUY" | "SELL";
  size: bigint;
  limit?: bigint;
  ttlMinutes: number;
  invitees: Address[];
};

function Composer({
  markets,
  settlement,
  disabled,
  busy,
  onSubmit,
}: {
  markets: DeskMarket[];
  settlement: DeskAsset;
  disabled: boolean;
  busy: boolean;
  onSubmit: (d: Draft) => void;
}) {
  const [symbol, setSymbol] = useState(markets.find((m) => m.symbol === "NVDA")?.symbol ?? markets[0]?.symbol ?? "");
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [size, setSize] = useState("");
  const [limit, setLimit] = useState("");
  const [ttl, setTtl] = useState("15");
  const [invitees, setInvitees] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const market = markets.find((m) => m.symbol === symbol);
    const addrs = invitees.split(/[\s,]+/).filter(Boolean);
    const bad = addrs.find((a) => !isAddress(a));
    try {
      if (!market) throw new Error("pick a market");
      if (bad) throw new Error(`not an address: ${bad}`);
      if (addrs.length === 0) throw new Error("invite at least one counterparty");
      const s = parseUnits(size || "0", market.decimals);
      if (s <= BigInt(0)) throw new Error("size must be above zero");
      const l = limit ? parseUnits(limit, settlement.decimals) : undefined;
      const t = Number(ttl);
      if (!Number.isInteger(t) || t < 1 || t > 1440) throw new Error("expiry must be 1 to 1440 minutes");
      setProblem(null);
      onSubmit({ market, side, size: s, limit: l, ttlMinutes: t, invitees: addrs.map((a) => getAddress(a)) });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  };

  const field =
    "mt-1.5 h-10 w-full rounded-md border border-line bg-ink-950 px-3 font-mono text-sm text-fg placeholder:text-fg-3 focus:border-line-strong focus:outline-none";

  return (
    <form onSubmit={submit} className="mt-4 grid gap-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
        <label className="block min-w-0">
          <span className="label">Market</span>
          <select className={field} value={symbol} onChange={(e) => setSymbol(e.target.value)}>
            {markets.map((m) => (
              <option key={m.address} value={m.symbol}>
                {m.symbol} · {m.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend className="label">Side</legend>
          <div className="mt-1.5 flex h-10 rounded-md border border-line">
            {(["BUY", "SELL"] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={side === s}
                onClick={() => setSide(s)}
                className={
                  "px-4 font-mono text-xs " + (side === s ? "bg-paper text-ink-950" : "text-fg-2 hover:text-fg")
                }
              >
                {s}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="label">Size (shares)</span>
          <input
            className={field}
            inputMode="decimal"
            placeholder="40"
            value={size}
            onChange={(e) => setSize(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="label">
            {side === "BUY" ? "Max total" : "Min total"} ({settlement.symbol}, optional)
          </span>
          <input
            className={field}
            inputMode="decimal"
            placeholder="kept private"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
      </div>
      <label className="block">
        <span className="label">Invite (addresses with an unlocked inbox)</span>
        <textarea
          className={field + " h-20 py-2"}
          placeholder="0x…"
          value={invitees}
          onChange={(e) => setInvitees(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-end gap-4">
        <label className="block w-28">
          <span className="label">Expires (min)</span>
          <input className={field} inputMode="numeric" value={ttl} onChange={(e) => setTtl(e.target.value)} />
        </label>
        <button className="btn-signal" disabled={disabled}>
          {busy ? "Encrypting and signing" : "Send encrypted request"}
        </button>
      </div>
      {problem && <p className="font-mono text-xs text-danger">{problem}</p>}
      
    </form>
  );
}

function InboxRow({
  item,
  me,
  myKey,
  markets,
  settlement,
  busy,
  onQuote,
  onCounter,
  onRevise,
  onAccept,
  onCancel,
}: {
  item: InboxItem;
  me: Address;
  myKey: CoordinationKeyPair;
  markets: DeskMarket[];
  settlement: DeskAsset;
  busy: boolean;
  onQuote: (pay: bigint) => void;
  onCounter: (quoteId: Hex, pay: bigint) => void;
  onRevise: (replaces: Hex, pay: bigint) => void;
  onAccept: (quoteId: Hex, termsHash: Hex) => void;
  onCancel: () => void;
}) {
  const { rfq } = item;
  const market = markets.find((m) => m.address.toLowerCase() === rfq.marketAddress.toLowerCase());
  const dec = market?.decimals ?? 18;
  const sym = market?.symbol ?? short(rfq.marketAddress);
  const fmtPay = (v: string | bigint) =>
    `${Number(formatUnits(BigInt(v), settlement.decimals)).toLocaleString("en-US")} ${settlement.symbol}`;
  const open = rfq.status === "OPEN" || rfq.status === "QUOTING" || rfq.status === "NEGOTIATING";
  const [pay, setPay] = useState("");
  const [counterFor, setCounterFor] = useState<Hex | null>(null);
  const [counterPay, setCounterPay] = useState("");
  const isReplaced = (id: string) => item.replaced.some((x) => x.toLowerCase() === id.toLowerCase());
  const myCounters = useMemo(() => {
    const out: Record<string, { pay: string; note?: string }> = {};
    for (const c of item.counters) {
      try {
        const b = item.role === "invitee" ? openCounter(myKey, c) : null;
        if (b) out[c.quoteId.toLowerCase()] = { pay: b.payAmount, note: b.note };
        else out[c.quoteId.toLowerCase()] = { pay: "" };
      } catch {}
    }
    return out;
  }, [item.counters, item.role, myKey]);

  // Plaintext is recovered locally: maker from tab storage, invitee by opening the envelope.
  const body = useMemo<RfqBody | null>(() => {
    if (item.role === "maker") return loadBodies()[rfq.id.toLowerCase()] ?? null;
    try {
      return openInvitation(myKey, me, item);
    } catch {
      return null;
    }
  }, [item, myKey, me, rfq.id]);

  const left = rfq.expiresAt - nowSec();

  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-mono text-sm text-fg">
          {rfq.side} {body ? formatUnits(BigInt(body.size), dec) : <span className="redacted">0000</span>} {sym}
        </span>
        <span className="font-mono text-[11px] uppercase tracking-wider text-fg-3">
          {item.role === "maker" ? (
            `you asked ${item.invitees.length}`
          ) : (
            <>
              from <span className="normal-case">{short(rfq.maker)}</span>
            </>
          )}
        </span>
        <span
          className={
            "font-mono text-[11px] uppercase tracking-wider " +
            (rfq.status === "ACCEPTED" ? "text-celadon" : "text-fg-2")
          }
        >
          {rfq.status.toLowerCase().replace("_", " ")}
        </span>
        {open && left > 0 && <span className="font-mono text-[11px] text-fg-3">{Math.ceil(left / 60)} min left</span>}
      </div>

      {item.role === "maker" && body?.limitPayAmount && (
        <p className="mt-1 font-mono text-xs text-fg-3">your limit {fmtPay(body.limitPayAmount)} (not shared)</p>
      )}

      {item.role === "maker" && item.quotes.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[460px] text-left font-mono text-xs">
            <thead className="text-fg-3">
              <tr>
                <th className="py-1.5 font-normal">From</th>
                <th className="py-1.5 font-normal">Total</th>
                <th className="py-1.5 font-normal">Per share</th>
                <th className="py-1.5 font-normal">Checks</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {item.quotes.map((q) => {
                let total = "";
                let per = "";
                let problems: string[] = ["cannot open"];
                try {
                  const t = openQuote(myKey, q).terms;
                  total = fmtPay(t.payAmount);
                  const sz = Number(formatUnits(BigInt(t.deliverAmount), dec));
                  per = sz ? (Number(formatUnits(BigInt(t.payAmount), settlement.decimals)) / sz).toFixed(2) : "";
                  problems = body ? checkQuote(rfq, body, q, t, nowSec()) : ["request body not in this tab"];
                } catch {}
                const won = item.acceptedQuoteId?.toLowerCase() === q.quoteId.toLowerCase();
                const gone = isReplaced(q.quoteId);
                const countered = !!myCounters[q.quoteId.toLowerCase()];
                if (gone) problems = ["replaced by a revision"];
                return (
                  <tr key={q.quoteId} className={"border-t border-line" + (gone ? " opacity-50" : "")}>
                    <td className="py-2 text-fg-2">{short(q.sender)}</td>
                    <td className="py-2 text-fg">{total || <span className="redacted">000000</span>}</td>
                    <td className="py-2 text-fg-2">{per}</td>
                    <td className={"py-2 " + (gone ? "text-fg-3" : problems.length ? "text-warn" : "text-fg-2")}>
                      {problems.length ? problems.join(", ") : "ok"}
                    </td>
                    <td className="py-2 text-right">
                      {won ? (
                        <span className="text-celadon">accepted</span>
                      ) : gone ? (
                        <span className="text-fg-3">replaced</span>
                      ) : (
                        open && (
                          <span className="inline-flex gap-2">
                            {problems.length === 0 && (
                              <button
                                className="rounded border border-line-strong px-2.5 py-1 text-fg hover:border-fg-2"
                                disabled={busy}
                                onClick={() => onAccept(q.quoteId as Hex, q.quoteCommitment as Hex)}
                              >
                                Accept
                              </button>
                            )}
                            <button
                              className="rounded border border-line px-2.5 py-1 text-fg-2 hover:text-fg"
                              disabled={busy}
                              onClick={() => setCounterFor(counterFor === q.quoteId ? null : (q.quoteId as Hex))}
                            >
                              {countered ? "Counter again" : "Counter"}
                            </button>
                          </span>
                        )
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {open && counterFor && (
            <form
              className="mt-3 flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const v = counterPay ? parseUnits(counterPay, settlement.decimals) : BigInt(0);
                if (v > BigInt(0)) {
                  onCounter(counterFor, v);
                  setCounterFor(null);
                  setCounterPay("");
                }
              }}
            >
              <label className="block">
                <span className="label">Counter {short(counterFor)} · total ({settlement.symbol})</span>
                <input className={"mt-1.5 h-9 w-40 rounded-md border border-line bg-ink-950 px-3 font-mono text-sm text-fg focus:border-line-strong focus:outline-none"} inputMode="decimal" value={counterPay} onChange={(e) => setCounterPay(e.target.value)} />
              </label>
              <button className="h-9 rounded-md bg-paper px-4 font-mono text-xs text-ink-950 hover:bg-white" disabled={busy || !counterPay}>
                Send encrypted counter
              </button>
              <p className="w-full font-mono text-[11px] text-fg-3">Sealed to the quoter. The relay sees that you countered, not the price. Not binding.</p>
            </form>
          )}
        </div>
      )}

      {item.role === "maker" && open && (
        <button className="mt-3 font-mono text-xs text-fg-3 hover:text-danger" disabled={busy} onClick={onCancel}>
          Cancel request
        </button>
      )}

      {item.role === "invitee" && (
        <div className="mt-3">
          {item.quotes.map((q) => {
            const c = myCounters[q.quoteId.toLowerCase()];
            const gone = isReplaced(q.quoteId);
            return (
              <div key={q.quoteId} className={"font-mono text-xs text-fg-2" + (gone ? " opacity-50" : "")}>
                <p>
                  your quote {short(q.quoteCommitment)} {gone ? "replaced" : "sent"}
                  {item.acceptedQuoteId?.toLowerCase() === q.quoteId.toLowerCase() && <span className="text-celadon"> · accepted</span>}
                </p>
                {c?.pay && !gone && (
                  <p className="mt-1 text-warn">
                    maker countered at {fmtPay(c.pay)}
                    {c.note ? ` · "${c.note}"` : ""}
                    {open && (
                      <button
                        className="ml-3 rounded border border-line-strong px-2.5 py-1 text-fg hover:border-fg-2"
                        disabled={busy}
                        onClick={() => onRevise(q.quoteId as Hex, BigInt(c.pay))}
                      >
                        Revise to {fmtPay(c.pay)}
                      </button>
                    )}
                  </p>
                )}
              </div>
            );
          })}
          {open && body && (
            <form
              className="mt-2 flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const v = pay ? parseUnits(pay, settlement.decimals) : BigInt(0);
                if (v > BigInt(0)) onQuote(v);
              }}
            >
              <label className="block">
                <span className="label">Your total ({settlement.symbol})</span>
                <input
                  className="mt-1.5 h-9 w-40 rounded-md border border-line bg-ink-950 px-3 font-mono text-sm text-fg focus:border-line-strong focus:outline-none"
                  inputMode="decimal"
                  value={pay}
                  onChange={(e) => setPay(e.target.value)}
                />
              </label>
              <button
                className="h-9 rounded-md bg-paper px-4 font-mono text-xs text-ink-950 hover:bg-white"
                disabled={busy || !pay}
              >
                Send encrypted quote
              </button>
            </form>
          )}
        </div>
      )}

      {item.termsHash && (
        <p className="mt-3 font-mono text-xs text-fg-3">
          terms hash {short(item.termsHash)}. Next: either side opens the BilateralEscrow deal with these exact terms
          (SDK <code>settlement.prepareFund</code> or MCP <code>blackout_fund_settlement</code>). The terms become public
          on-chain at funding.
        </p>
      )}
    </li>
  );
}
