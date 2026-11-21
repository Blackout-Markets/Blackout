#!/usr/bin/env python3
"""On-chain monitor for a BLACKOUT deployment (read-only, no keys).

  RPC_URL=... python3 script/monitor.py [--chain 46630] [--from N] [--blocks 5000] [--state FILE]

Two passes:
  1. invariants (current state): every owned contract is owned by the AdminGate with no pending transfer,
     the gate is wired to the recorded timelock/guardian, the timelock delay matches the deployment.
  2. events in a block window over all deployed contracts, classified:
       CRITICAL  ownership moves, timelock role/delay changes, anything executed through the gate
       WARN      allow-list additions, cap raises, proof types registered/activated, timelock calls scheduled
                 (= an admin change will land after the delay: review it NOW), refunds/cancels above threshold
       INFO      settlement/vault activity counts
Exit code: 0 ok, 1 WARN, 2 CRITICAL (cron-friendly). With ALERT_WEBHOOK_URL set, WARN/CRITICAL lines are POSTed
as {"content": ..., "text": ...} (Discord and Slack compatible). With --state, the next run resumes after the last
scanned block. Getting the RPC wrong is reported as CRITICAL: a silent monitor is worse than a noisy one.
"""
import argparse, json, os, subprocess, sys, urllib.error, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RPC = os.environ.get("RPC_URL", "")
LOGS_RPC = os.environ.get("LOGS_RPC_URL") or RPC  # eth_getLogs range limits differ: Alchemy free = 10, RH public = 100k
CHUNK = int(os.environ.get("MONITOR_CHUNK", "10000"))  # shrinks automatically on "range too large" errors
if os.environ.get("MONITOR_RESOLVE"):  # host:ip, for networks whose DNS blocks the RPC host (like curl --resolve)
    import socket
    _h, _ip = os.environ["MONITOR_RESOLVE"].split(":")
    _gai = socket.getaddrinfo
    socket.getaddrinfo = lambda host, *a, **k: _gai(_ip if host == _h else host, *a, **k)
REFUND_THRESHOLD = int(os.environ.get("MONITOR_REFUND_THRESHOLD", "3"))

def cast(*a):
    r = subprocess.run(["cast", *a, "--rpc-url", RPC], capture_output=True, text=True, timeout=120)
    if r.returncode:
        raise RuntimeError(f"cast {a[0]}: {r.stderr.strip()[:200]}".replace(RPC, "<rpc>"))
    out = r.stdout.strip()
    if out.startswith("{"):
        d = json.loads(out)
        return d.get("data", d) if "schema_version" in d else d
    return json.loads(out) if out.startswith("[") else out

def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(LOGS_RPC, body, {"Content-Type": "application/json", "User-Agent": "blackout-monitor"})
    try:
        d = json.loads(urllib.request.urlopen(req, timeout=60).read())
    except urllib.error.HTTPError as e:
        d = json.loads(e.read() or b"{}")
    if "error" in d:
        raise RuntimeError(str(d["error"].get("message", d["error"]))[:200])
    return d["result"]

def get_logs(addrs, start, end):
    """All logs of `addrs` in [start, end]; halves the range while the provider rejects it."""
    try:
        return rpc("eth_getLogs", [{"fromBlock": hex(start), "toBlock": hex(end), "address": addrs}])
    except RuntimeError as e:
        m = str(e).lower()
        if end > start and any(w in m for w in ("range", "spans", "block", "limit", "too many")):
            mid = (start + end) // 2
            return get_logs(addrs, start, mid) + get_logs(addrs, mid + 1, end)
        raise

def topic(sig):
    return subprocess.run(["cast", "keccak", sig], capture_output=True, text=True).stdout.strip().lower()

# name -> (severity, signature). Severity "cap" = WARN only if the cap went up, "allow" = WARN only on allowed=true.
EVENTS = {
    "OwnershipTransferStarted": ("CRITICAL", "OwnershipTransferStarted(address,address)"),
    "OwnershipTransferred": ("CRITICAL", "OwnershipTransferred(address,address)"),
    "RoleGranted": ("CRITICAL", "RoleGranted(bytes32,address,address)"),
    "RoleRevoked": ("CRITICAL", "RoleRevoked(bytes32,address,address)"),
    "MinDelayChange": ("CRITICAL", "MinDelayChange(uint256,uint256)"),
    "Executed": ("CRITICAL", "Executed(address,bytes)"),
    "CallScheduled": ("WARN", "CallScheduled(bytes32,uint256,address,uint256,bytes,bytes32,uint256)"),
    "Cancelled(timelock)": ("WARN", "Cancelled(bytes32)"),
    "Tightened": ("WARN", "Tightened(address,bytes4,bytes32,uint256)"),
    "ModuleSet": ("allow", "ModuleSet(address,bool)"),
    "AssetSet": ("allow", "AssetSet(address,bool)"),
    "ConditionSet": ("allow", "ConditionSet(address,bool)"),
    "DepositCapSet": ("cap", "DepositCapSet(address,uint256)"),
    "ProofTypeRegistered": ("WARN", "ProofTypeRegistered(bytes32,address)"),
    "ProofTypeActive": ("allow", "ProofTypeActive(bytes32,bool)"),
    "SettlementCreated": ("INFO", "SettlementCreated(bytes32,address,bytes32)"),
    "Funded": ("INFO", "Funded(bytes32,address)"),
    "Finalized": ("INFO", "Finalized(bytes32,address)"),
    "Refunded": ("refund", "Refunded(bytes32)"),
    "Cancelled": ("refund", "Cancelled(bytes32,address)"),
    "SettlementReceipt": ("INFO", "SettlementReceipt(bytes32,bytes32,bytes32)"),
    "NewCommitment": ("INFO", "NewCommitment(bytes32,uint256,bytes)"),
    "NewNullifier": ("INFO", "NewNullifier(bytes32)"),
    "ProofVerified": ("INFO", None),
}
BY_TOPIC = {topic(sig): (name, sev) for name, (sev, sig) in EVENTS.items() if sig}

def load(chain):
    dep = {}
    for f in (f"chain-{chain}.json", f"shielded-chain-{chain}.json", f"governance-chain-{chain}.json"):
        p = ROOT / "deployments" / f
        if p.exists():
            dep.update({k: v for k, v in json.loads(p.read_text()).items()})
    if not dep:
        sys.exit(f"no deployments for chain {chain}")
    return dep

def main():
    if not RPC:
        sys.exit("set RPC_URL")
    ap = argparse.ArgumentParser()
    ap.add_argument("--chain", type=int)
    ap.add_argument("--from", dest="frm", type=int)
    ap.add_argument("--blocks", type=int, default=5000)
    ap.add_argument("--state")
    a = ap.parse_args()
    alerts, info = [], {}

    def alert(sev, msg):
        alerts.append((sev, msg))
        print(f"  {sev:<8} {msg}")

    try:
        chain = int(cast("chain-id"))
        if a.chain and a.chain != chain:
            sys.exit(f"RPC is chain {chain}, expected {a.chain}")
        dep = load(chain)
        head = int(cast("block-number"))
    except Exception as e:  # unreachable RPC = blind monitor
        print(f"  CRITICAL rpc unreachable: {e}")
        notify([("CRITICAL", f"monitor blind: {e}")], 0)
        return 2

    addrs = {k: v for k, v in dep.items() if isinstance(v, str) and v.startswith("0x") and len(v) == 42 and k != "guardian"}
    gate, tl = dep.get("AdminGate"), dep.get("TimelockController")
    print(f"chain {chain} head {head}")

    print("invariants")
    if gate:
        for name in ("SettlementFactory", "ShieldedVault", "ProofRegistry"):
            if name not in dep:
                continue
            try:
                own = cast("call", dep[name], "owner()(address)").lower()
                pend = cast("call", dep[name], "pendingOwner()(address)").lower()
            except Exception as e:
                alert("CRITICAL", f"{name} unreadable: {e}"); continue
            if own != gate.lower():
                alert("CRITICAL", f"{name} owner {own} is not the AdminGate")
            if int(pend, 16) != 0:
                alert("CRITICAL", f"{name} pending owner {pend}")
        if tl:
            if cast("call", gate, "timelock()(address)").lower() != tl.lower():
                alert("CRITICAL", "AdminGate.timelock changed")
            if cast("call", gate, "guardian()(address)").lower() != dep["guardian"].lower():
                alert("CRITICAL", "AdminGate.guardian changed")
            delay = int(cast("call", tl, "getMinDelay()(uint256)").split()[0])
            if delay != int(dep.get("minDelay", delay)):
                alert("CRITICAL", f"timelock delay {delay} != recorded {dep['minDelay']}")
    else:
        alert("WARN", "no governance deployment: owners are not behind a timelock")
    if not any(s == "CRITICAL" for s, _ in alerts):
        print("  ok       owners, gate wiring, timelock delay")

    st = Path(a.state) if a.state else None
    frm = a.frm if a.frm is not None else (int(st.read_text()) + 1 if st and st.exists() else max(0, head - a.blocks))
    print(f"events {frm}..{head} ({len(addrs)} contracts)")
    names = {v.lower(): k for k, v in addrs.items()}
    caps = {}
    refunds = 0
    for start in range(frm, head + 1, CHUNK):
        end = min(start + CHUNK - 1, head)
        try:
            logs = get_logs(list(addrs.values()), start, end)
        except Exception as e:
            alert("CRITICAL", f"logs {start}..{end} failed: {e}"); continue
        if True:
            for lg in logs or []:
                t = lg["topics"]
                name, sev = BY_TOPIC.get(t[0].lower(), (None, None))
                if not name:
                    continue
                where = f"{names.get(lg['address'].lower(), lg['address'])} blk {int(lg['blockNumber'], 16)} tx {lg['transactionHash']}"
                data = lg["data"][2:]
                if sev == "allow":
                    if int(data[:64] or "0", 16) == 1:
                        alert("WARN", f"{name} enabled 0x{t[1][-40:]} @ {where}")
                    else:
                        info[name + "(off)"] = info.get(name + "(off)", 0) + 1
                elif sev == "cap":
                    tok, new = t[1], int(data[:64], 16)
                    old = caps.get(tok)
                    if old is None or new > old:
                        alert("WARN", f"deposit cap set {new} for 0x{tok[-40:]} @ {where}")
                    caps[tok] = new
                elif sev == "refund":
                    refunds += 1
                    info[name] = info.get(name, 0) + 1
                elif sev == "INFO":
                    info[name] = info.get(name, 0) + 1
                else:
                    alert(sev, f"{name} @ {where}")
    if refunds >= REFUND_THRESHOLD:
        alert("WARN", f"{refunds} refunds/cancels in window (threshold {REFUND_THRESHOLD})")
    print("activity " + (", ".join(f"{k}={v}" for k, v in sorted(info.items())) or "none"))
    if st and not any("logs " in m and "failed" in m for _, m in alerts):
        st.write_text(str(head))  # never advance past a window whose logs could not be read

    rc = 2 if any(s == "CRITICAL" for s, _ in alerts) else 1 if alerts else 0
    print(["monitor OK", "monitor WARN", "monitor CRITICAL"][rc])
    notify(alerts, chain)
    return rc

def notify(alerts, chain):
    url = os.environ.get("ALERT_WEBHOOK_URL")
    if not url or not alerts:
        return
    msg = f"BLACKOUT monitor chain {chain}\n" + "\n".join(f"[{s}] {m}" for s, m in alerts)[:1900]
    req = urllib.request.Request(url, json.dumps({"content": msg, "text": msg}).encode(), {"Content-Type": "application/json", "User-Agent": "blackout-monitor (https://github.com/BlackoutMarkets/blackout, 1.0)"})
    try:
        urllib.request.urlopen(req, timeout=15)
    except Exception as e:
        print(f"  webhook failed: {e}")

if __name__ == "__main__":
    sys.exit(main())
