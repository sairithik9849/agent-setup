#!/usr/bin/env python3
"""Usage numbers for the Herdr usage bar. Prints one JSON object to stdout.

Claude: GET https://api.anthropic.com/api/oauth/usage with Claude Code's own OAuth token, read
from the macOS keychain item "Claude Code-credentials".
The token is only sent to api.anthropic.com and never written anywhere. Results (percentages and
reset times only) are cached in ~/.cache/herdr-claude-status/usage.json for MIN_INTERVAL seconds.

Codex: GET https://chatgpt.com/backend-api/wham/usage with the token in ~/.codex/auth.json (sent only to
chatgpt.com); when that gives nothing, the newest rate_limits record in ~/.codex/sessions rollout files (local).

Accounts (lib/accounts.py): the numbers are the ACTIVE account's. Claude Code keeps an added account's login in
the keychain item "Claude Code-credentials-" + the first 8 hex of sha256(its config folder);
Codex keeps it in <account folder>/auth.json. Each account has its own cache file, and "account" in the output
is its short name (the part of the email before @) when it is not the system login.
--all (the usage panel) adds "all": every login of each provider with its own numbers. A login that is not in use
may have an expired token: that is an error here, never a refresh, which could sign the person out elsewhere.
"""
import glob, hashlib, json, os, ssl, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
import accounts


def tls():
    """An HTTPS context that trusts the system's roots. A python.org Python ships with no CA store of its own
    until its "Install Certificates" step runs: every request then fails with CERTIFICATE_VERIFY_FAILED."""
    ctx = ssl.create_default_context()
    if not ctx.cert_store_stats().get("x509_ca"):
        try:
            import certifi
            ctx.load_verify_locations(certifi.where())
        except Exception:
            for path in ("/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt"):
                if os.path.exists(path):
                    ctx.load_verify_locations(path)
                    break
    return ctx


TLS = tls()


def stale_if_old(info):
    """Numbers kept from an earlier fetch after a failed one: marked stale once they are an hour old or a window
    they show has already reset, so the bar never passes them off as current."""
    now = time.time()
    if now - info.get("fetched_at", 0) > 3600 or any((w.get("resets_at") or now + 1) < now for w in info.get("windows") or []):
        info["stale"] = True
    return info
from datetime import datetime

CACHE_DIR = os.path.expanduser("~/.cache/herdr-claude-status")
CACHE = os.path.join(CACHE_DIR, "usage.json")
MIN_INTERVAL = 300
FORCE = "--force" in sys.argv


def iso(ts):
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def claude_fetch(acct):
    service = "Claude Code-credentials"
    if acct["dir"]:
        service += "-" + hashlib.sha256(acct["dir"].encode()).hexdigest()[:8]
    raw = subprocess.run(["security", "find-generic-password", "-s", service, "-w"],
                         capture_output=True, text=True, timeout=15)
    if raw.returncode != 0:
        return {"error": "keychain"}
    login = json.loads(raw.stdout).get("claudeAiOauth") or {}
    token = login.get("accessToken")
    if not token:
        return {"error": "no-token"}
    req = urllib.request.Request("https://api.anthropic.com/api/oauth/usage", headers={
        "Authorization": "Bearer " + token, "anthropic-beta": "oauth-2025-04-20", "User-Agent": "herdr-usage-bar"})
    try:
        data = json.load(urllib.request.urlopen(req, timeout=15, context=TLS))
    except urllib.error.HTTPError as e:
        return {"error": "http-%d" % e.code}
    except Exception:
        return {"error": "network"}
    out = {"windows": [], "plan": login.get("subscriptionType")}
    fh = data.get("five_hour")
    if isinstance(fh, dict) and isinstance(fh.get("utilization"), (int, float)):
        out["windows"].append({"name": "5h", "percent": fh["utilization"], "resets_at": iso(fh.get("resets_at") or "")})
    for lim in data.get("limits") or []:
        if not isinstance(lim, dict) or not isinstance(lim.get("percent"), (int, float)):
            continue
        scope = ((lim.get("scope") or {}).get("model") or {}).get("display_name")
        if lim.get("kind") == "weekly_all":
            name = "7d"
        elif scope:
            name = scope
        else:
            continue
        out["windows"].append({"name": name, "percent": lim["percent"], "resets_at": iso(lim.get("resets_at") or "")})
    return out


def claude(acct):
    cache = CACHE if not acct["dir"] else os.path.join(CACHE_DIR, "usage-claude-%s.json" % acct["id"])
    try:
        cached = json.load(open(cache))
    except Exception:
        cached = None
    if cached and not FORCE and time.time() - cached.get("fetched_at", 0) < MIN_INTERVAL:
        return cached
    fresh = claude_fetch(acct)
    fresh["fetched_at"] = time.time()
    if "error" in fresh and cached and "windows" in cached:
        cached["error"] = fresh["error"]  # keep the last good numbers, note the failure
        return stale_if_old(cached)
    os.makedirs(CACHE_DIR, exist_ok=True)
    tmp = cache + ".tmp"
    with open(tmp, "w") as f:
        json.dump(fresh, f)
    os.replace(tmp, cache)
    return fresh


def codex():
    files = glob.glob(os.path.expanduser("~/.codex/sessions/**/rollout-*.jsonl"), recursive=True)
    files.sort(key=lambda f: os.path.getmtime(f), reverse=True)
    for f in files[:5]:
        last = None
        try:
            with open(f, errors="replace") as fh:
                for line in fh:
                    if '"rate_limits"' in line:
                        last = line
        except OSError:
            continue
        if not last:
            continue
        try:
            rec = json.loads(last)
        except ValueError:
            continue
        stack = [rec]
        rl = None
        while stack:
            o = stack.pop()
            if isinstance(o, dict):
                if isinstance(o.get("rate_limits"), dict):
                    rl = o["rate_limits"]
                    break
                stack.extend(o.values())
        if not rl:
            continue
        windows = []
        for key in ("primary", "secondary"):
            w = rl.get(key)
            if isinstance(w, dict) and isinstance(w.get("used_percent"), (int, float)):
                mins = w.get("window_minutes") or 0
                name = "5h" if mins and mins <= 300 else "7d" if mins >= 10080 else "%dh" % (mins // 60)
                windows.append({"name": name, "percent": w["used_percent"], "resets_at": w.get("resets_at")})
        observed = iso(rec.get("timestamp") or "") or os.path.getmtime(f)
        stale = any((w.get("resets_at") or 0) < time.time() for w in windows) or not windows
        return {"windows": windows, "observed_at": observed, "stale": stale}
    return {"windows": [], "stale": True}


def cached(name, fetch):
    """Per-provider cache: ~/.cache/herdr-claude-status/usage-<name>.json, refreshed every MIN_INTERVAL."""
    path = os.path.join(CACHE_DIR, "usage-%s.json" % name)
    try:
        old = json.load(open(path))
    except Exception:
        old = None
    if old and not FORCE and time.time() - old.get("fetched_at", 0) < MIN_INTERVAL:
        return old
    try:
        fresh = fetch()
    except Exception:
        fresh = {"error": "failed"}
    fresh["fetched_at"] = time.time()
    if "error" in fresh and old and old.get("windows"):
        old["error"] = fresh["error"]
        return stale_if_old(old)
    os.makedirs(CACHE_DIR, exist_ok=True)
    with open(path + ".tmp", "w") as f:
        json.dump(fresh, f)
    os.replace(path + ".tmp", path)
    return fresh


def get_json(url, headers):
    req = urllib.request.Request(url, headers={"User-Agent": "herdr-usage-bar", "Accept": "application/json", **headers})
    try:
        return json.load(urllib.request.urlopen(req, timeout=15, context=TLS)), None
    except urllib.error.HTTPError as e:
        return None, "http-%d" % e.code
    except Exception:
        return None, "network"


def codex_live(home=None):
    # Token from ~/.codex/auth.json, or the active account folder's auth.json;
    # sent only to chatgpt.com.
    tokens = json.load(open(os.path.join(home or os.path.expanduser("~/.codex"), "auth.json"))).get("tokens") or {}
    if not tokens.get("access_token"):
        return {"error": "no-token"}
    headers = {"Authorization": "Bearer " + tokens["access_token"]}
    if tokens.get("account_id"):
        headers["ChatGPT-Account-Id"] = tokens["account_id"]
    data, err = get_json("https://chatgpt.com/backend-api/wham/usage", headers)
    if err:
        return {"error": err}
    windows = []
    for key in ("primary_window", "secondary_window"):
        w = (data.get("rate_limit") or {}).get(key)
        if not isinstance(w, dict) or not isinstance(w.get("used_percent"), (int, float)):
            continue
        secs = w.get("limit_window_seconds") or 0
        name = "5h" if secs and secs <= 18000 else "7d" if secs >= 604800 else "%dh" % (secs // 3600)
        windows.append({"name": name, "percent": w["used_percent"], "resets_at": w.get("reset_at")})
    # Weekly first (it's the one that runs out), like Orca.
    windows.sort(key=lambda w: w["name"] != "7d")
    return {"windows": windows, "plan": data.get("plan_type")}


def codex_best(acct):
    if acct["dir"]:
        # Another account: its own numbers only (the local rollout files are shared by every account).
        return cached("codex-%s" % acct["id"], lambda: codex_live(acct["dir"]))
    live = cached("codex", codex_live)
    return live if live.get("windows") else codex()


def tagged(info, acct):
    return dict(info, account=acct["short"]) if acct["dir"] else info


def every(fetch, sec):
    """Each login of one provider (sec: its part of accounts.cmd_list()) with its own numbers."""
    rows = [{"id": "default", "dir": None, "name": "System default", **sec["default"]}]
    rows += [{**a, "name": a["label"] or a["email"] or a["id"]} for a in sec["accounts"]]
    with ThreadPoolExecutor() as pool:  # one slow login must not hold up the others
        infos = list(pool.map(fetch, rows))
    return [{"id": r["id"], "name": r["name"], "email": r["email"], "signedIn": r["signedIn"],
             "active": r["id"] == sec["active"], "usage": i} for r, i in zip(rows, infos)]


try:
    REG = accounts.load()
    A_CLAUDE, A_CODEX = accounts.active("claude", REG), accounts.active("codex", REG)
except Exception:
    A_CLAUDE = A_CODEX = {"id": "default", "dir": None, "short": None}
out = {}
if "--all" in sys.argv:
    names = accounts.cmd_list()
    out["all"] = {"claude": every(claude, names["claude"]), "codex": every(codex_best, names["codex"])}
    FORCE = False  # just fetched: the two below come from the cache
print(json.dumps(dict(out, claude=tagged(claude(A_CLAUDE), A_CLAUDE), codex=tagged(codex_best(A_CODEX), A_CODEX),
                      now=time.time())))
