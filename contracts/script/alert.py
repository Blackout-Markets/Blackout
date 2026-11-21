"""Alert delivery shared by monitor.py and uptime.py (stdlib only, no cast/RPC needed)."""
import json, os, urllib.request


def notify(alerts, chain):
    url = os.environ.get("ALERT_WEBHOOK_URL")
    if not url or not alerts:
        return
    head = f"BLACKOUT monitor chain {chain}" if isinstance(chain, int) else f"BLACKOUT {chain}"
    msg = head + "\n" + "\n".join(f"[{s}] {m}" for s, m in alerts)[:1900]
    req = urllib.request.Request(url, json.dumps({"content": msg, "text": msg}).encode(), {"Content-Type": "application/json", "User-Agent": "blackout-monitor (https://github.com/BlackoutMarkets/blackout, 1.0)"})
    try:
        urllib.request.urlopen(req, timeout=15)
    except Exception as e:
        print(f"  webhook failed: {e}")
