#!/usr/bin/env python3
"""Uptime check for the BLACKOUT web app: GET <base>/api/health, alert through monitor.notify() when it is down.

usage: uptime.py [base_url]   (default $WEB_URL)   exit 0 ok, 1 degraded (status != ok), 2 down / unreachable
Retries once after 20 s so a single cold start or blip does not page anyone.
"""
import json, os, sys, time, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from alert import notify  # noqa: E402


def probe(url):
    req = urllib.request.Request(url, headers={"User-Agent": "blackout-uptime"})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            body = json.loads(r.read() or b"{}")
            ms = int((time.time() - t) * 1000)
            if body.get("status") == "ok":
                return 0, f"ok {r.status} {ms} ms"
            bad = [c.get("name") for c in body.get("checks", []) if not c.get("ok")]
            return 1, f"degraded: status={body.get('status')} failing={bad} ({ms} ms)"
    except urllib.error.HTTPError as e:
        return 2, f"down: HTTP {e.code}"
    except Exception as e:
        return 2, f"down: {type(e).__name__}: {e}"[:300]


def main():
    base = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("WEB_URL", "")).rstrip("/")
    if not base:
        print("set WEB_URL or pass the base url")
        return 2
    url = base + "/api/health"
    rc, msg = probe(url)
    if rc:
        time.sleep(20)
        rc, msg = probe(url)
    print(f"uptime {base}: {msg}")
    if rc:
        notify([("CRITICAL" if rc == 2 else "WARN", f"web {base} {msg}")], "uptime")
    return rc


if __name__ == "__main__":
    sys.exit(main())
