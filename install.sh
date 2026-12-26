#!/usr/bin/env bash
# Omnimedia + Silo link installer, for Ubuntu 24.04. By Pedrod86.
# Films and shows stay on your Silo server and stream when you press play.
# Safe to run again: it keeps your settings and accounts.
set -euo pipefail

DIR=/opt/omnimedia
LINK=/opt/silo-link
ENVF=/etc/silo-link.env
MNT=/mnt/silo-link
PORT="${OMNI_PORT:-8090}"
IMAGE="${OMNI_IMAGE:-ghcr.io/pedrod86/omnimedia:latest}"

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die()  { printf '\n\033[1;31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
ask()  { local v; read -rp "$1" v </dev/tty; printf '%s' "$v"; }
hide() { local v; read -rsp "$1" v </dev/tty; echo >/dev/tty; printf '%s' "$v"; }

[ "$(id -u)" = 0 ] || die "run it with sudo: sudo bash install.sh"
command -v apt-get >/dev/null || die "this is made for Ubuntu"
[ -e /dev/fuse ] || die "this server has no /dev/fuse, so it cannot show Silo as a folder"

say "Installing the tools it needs"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3 rclone fuse3 curl openssl ca-certificates >/dev/null
command -v docker >/dev/null || apt-get install -y -qq docker.io >/dev/null
docker compose version >/dev/null 2>&1 || apt-get install -y -qq docker-compose-v2 >/dev/null
systemctl enable --now docker >/dev/null 2>&1 || true

mkdir -p "$DIR" "$LINK" "$MNT/media" /var/lib/silo-link

cat > "$LINK/bridge.py" <<'BRIDGE_EOF'
#!/usr/bin/env python3
"""silo-link bridge: shows a remote Silo library as a read-only folder.

Only the list of titles is kept on this machine. Video bytes are passed
straight through from Silo while something is playing and never saved.
"""
import concurrent.futures as cf
import email.utils
import http.client
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from xml.sax.saxutils import escape

BASE = os.environ.get("SILO_URL", "").strip().rstrip("/")
KEY = os.environ.get("SILO_API_KEY", "").strip()
PROFILE = os.environ.get("SILO_PROFILE_ID", "").strip()
STATE = os.environ.get("STATE_FILE", "/var/lib/silo-link/index.json")
PORT = int(os.environ.get("BRIDGE_PORT", "9790"))
SYNC_MIN = max(5, int(os.environ.get("SYNC_MINUTES", "30")))
RPS = float(os.environ.get("API_REQUESTS_PER_SECOND", "8"))
MOVIE_TTL, SERIES_TTL = 24 * 3600, 2 * 3600
AGENT = "silo-link/1.0"
MOVIES, SHOWS = "Movies", "TV Shows"
CHUNK = 256 * 1024
VIDEO = {"mkv", "mp4", "m4v", "avi", "mov", "ts", "m2ts", "webm", "wmv", "flv", "mpg", "mpeg", "ogv"}


def log(*a):
    print(*a, flush=True)


class ApiError(Exception):
    def __init__(self, status, msg):
        super().__init__(f"{status}: {msg}")
        self.status = status


def headers(extra=None):
    h = {"Authorization": "Bearer " + KEY, "User-Agent": AGENT}
    if PROFILE:
        h["X-Profile-Id"] = PROFILE
    h.update(extra or {})
    return h


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never forward the API key to a different address."""

    def redirect_request(self, *a, **k):
        return None


OPENER = urllib.request.build_opener(NoRedirect)
_rate_lock, _next_slot = threading.Lock(), 0.0


def throttle():
    global _next_slot
    with _rate_lock:
        now = time.monotonic()
        slot = max(now, _next_slot)
        _next_slot = slot + 1 / RPS
    time.sleep(max(0, slot - now))


def api(path, **params):
    url = BASE + "/api/v2" + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    for attempt in range(5):
        throttle()
        try:
            with OPENER.open(urllib.request.Request(url, headers=headers({"Accept": "application/json"})), timeout=60) as r:
                body = r.read()
            try:
                return json.loads(body)
            except ValueError:
                raise ApiError(0, "that address answered with a web page, not the Silo API") from None
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < 4:
                wait = e.headers.get("Retry-After", "")
                time.sleep(min(60, int(wait)) if wait.isdigit() else 2 ** attempt)
                continue
            detail = e.read(300).decode("utf-8", "replace")
            if 300 <= e.code < 400:
                detail = "it redirects to " + e.headers.get("Location", "?") + " - use that address instead"
            raise ApiError(e.code, detail) from None
        except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
            if attempt == 4:
                raise ApiError(0, f"cannot reach Silo ({getattr(e, 'reason', e)})") from None
            time.sleep(2 ** attempt)


def pick_profile():
    global PROFILE
    if PROFILE:
        return
    items = api("/profiles")["items"]
    if not items:
        raise ApiError(0, "that Silo account has no profile yet")
    best = next((p for p in items if p.get("is_primary")), items[0])
    PROFILE = str(best["id"])


def clean(s, limit=120):
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", s or "")
    s = re.sub(r"\s+", " ", s).strip(" .")
    while len(s.encode()) > limit:
        s = s[:-1]
    return s.strip(" .") or "Untitled"


def titled(it):
    name, year = clean(it.get("title")), it.get("year")
    if year and not name.endswith(f"({year})"):
        name += f" ({year})"
    return name


def ext(f):
    e = os.path.splitext(f.get("file_name") or f.get("file_path") or "")[1].lstrip(".").lower()
    if e in VIDEO:
        return e
    c = (f.get("container") or "").lower()
    for k, v in (("matroska", "mkv"), ("mkv", "mkv"), ("webm", "webm"), ("mp4", "mp4"), ("mov", "mp4"),
                 ("mpegts", "ts"), ("avi", "avi"), ("asf", "wmv"), ("wmv", "wmv"), ("ts", "ts")):
        if k in c:
            return v
    return "mkv"


def tag(d):
    for k in ("tmdb", "tvdb", "imdb"):
        if d.get(k + "_id"):
            return " {%s-%s}" % (k, clean(str(d[k + "_id"])))
    return ""


def movie_files(it):
    d = api("/catalog/items/" + urllib.parse.quote(it["content_id"], safe=""))
    base, out = titled({**it, **{k: d[k] for k in ("title", "year") if d.get(k)}}), []
    for v in d.get("versions") or []:
        if not v.get("file_size"):
            continue
        q = clean(v.get("resolution") or "file")
        out.append([f"{MOVIES}/{base}{tag(d)}/{base} - {q} [silo-{v['file_id']}].{ext(v)}", v["file_id"], v["file_size"]])
    return out


def series_files(it):
    cid = urllib.parse.quote(it["content_id"], safe="")
    d = api("/catalog/items/" + cid)
    base = titled({**it, **{k: d[k] for k in ("title", "year") if d.get(k)}})
    folder, files = f"{SHOWS}/{base}{tag(d)}", {}
    for season in api(f"/catalog/series/{cid}/seasons")["items"]:
        num = season["season_number"]
        try:
            episodes = api(f"/catalog/series/{cid}/seasons/{num}/episodes")["items"]
        except ApiError as e:
            if e.status != 404:
                raise
            continue
        for ep in episodes:
            for f in ep.get("files") or []:
                if f.get("file_size"):
                    files.setdefault(f["file_id"], (f, []))[1].append((ep["season_number"], ep["episode_number"], ep.get("title")))
    out = []
    for fid, (f, eps) in files.items():
        eps.sort(key=lambda e: e[:2])
        s, n, name = eps[0]
        code = f"S{s:02d}E{n:02d}"
        last = max(e[1] for e in eps if e[0] == s)
        if last != n:
            code += f"-E{last:02d}"
        q = clean(f.get("resolution") or "file")
        out.append([f"{folder}/Season {s:02d}/{base} - {code} - {clean(name, 80)} - {q} [silo-{fid}].{ext(f)}", fid, f["file_size"]])
    return out


class Index:
    """items: content_id -> {at, type, files:[[path, file_id, size]]}"""

    def __init__(self):
        self.items, self.tree, self.ready = {}, {}, False
        self.last_ok, self.last_error, self.stale = 0, "", set()
        self.wake = threading.Event()
        try:
            with open(STATE) as f:
                saved = json.load(f)
            if saved.get("url") == BASE:
                self.items, self.last_ok = saved["items"], saved["last_ok"]
                self.ready = True
                self.rebuild()
        except (OSError, ValueError, KeyError):
            pass

    def rebuild(self):
        tree = {"": {}, MOVIES: {}, SHOWS: {}}
        tree[""] = {MOVIES: None, SHOWS: None}
        for rec in self.items.values():
            for path, fid, size in rec["files"]:
                parts = path.split("/")
                for i in range(1, len(parts)):
                    tree.setdefault("/".join(parts[:i]), {})
                    tree["/".join(parts[:i - 1])][parts[i - 1]] = None
                tree["/".join(parts[:-1])][parts[-1]] = (str(fid), int(size))
        self.tree = tree

    def save(self):
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        with open(STATE + ".tmp", "w") as f:
            json.dump({"url": BASE, "last_ok": self.last_ok, "items": self.items}, f)
        os.replace(STATE + ".tmp", STATE)

    def sync(self):
        pick_profile()
        listing = {}
        for kind in ("movie", "series"):
            cursor = None
            while True:
                p = {"type": kind, "limit": 200, "sort": "title"}
                if cursor:
                    p["cursor"] = cursor
                page = api("/catalog", **p)
                for it in page["items"]:
                    listing[it["content_id"]] = (kind, it)
                info = page.get("page") or {}
                cursor = info.get("next_cursor")
                if not info.get("has_more") or not cursor:
                    break
        if not listing and self.items:
            raise ApiError(0, "Silo returned an empty library; keeping the previous list")
        now, items, todo = time.time(), {}, []
        stale, self.stale = self.stale, set()
        for cid, (kind, it) in listing.items():
            old = self.items.get(cid)
            if old:
                items[cid] = old
            ttl = MOVIE_TTL if kind == "movie" else SERIES_TTL
            if not old or cid in stale or not old["files"] or now - old["at"] > ttl:
                todo.append((cid, kind, it))
        failed = 0
        with cf.ThreadPoolExecutor(4) as pool:
            jobs = {pool.submit(movie_files if k == "movie" else series_files, it): (cid, k) for cid, k, it in todo}
            for n, job in enumerate(cf.as_completed(jobs), 1):
                cid, kind = jobs[job]
                try:
                    items[cid] = {"at": now, "type": kind, "files": job.result()}
                except ApiError as e:
                    if e.status in (401, 403):
                        for j in jobs:
                            j.cancel()
                        raise
                    if e.status == 404:
                        items.pop(cid, None)
                    else:
                        failed += 1
                if n % 200 == 0:
                    log(f"  read {n} of {len(todo)} titles")
        if todo and failed == len(todo):
            raise ApiError(0, "every title failed to load; keeping the previous list")
        self.items, self.last_ok = items, now
        self.rebuild()
        self.ready, self.last_error = True, ""
        self.save()
        log("synced:", self.summary(), f"({failed} will be retried)" if failed else "")

    def summary(self):
        recs = list(self.items.values())
        files = [f for r in recs for f in r["files"]]
        return "%d movies, %d shows, %d files, %.1f GB on Silo" % (
            sum(r["type"] == "movie" for r in recs), sum(r["type"] == "series" for r in recs),
            len(files), sum(f[2] for f in files) / 1e9)

    def mark_stale(self, fid):
        for cid, r in self.items.items():
            if any(str(f[1]) == fid for f in r["files"]):
                self.stale.add(cid)

    def loop(self):
        while True:
            self.wake.clear()
            wait = SYNC_MIN * 60
            try:
                self.sync()
            except Exception as e:  # keep serving the last good list
                self.last_error = str(e)
                log("sync failed:", e)
                wait = 60
            self.wake.wait(wait)


def open_stream(fid, start, end):
    url = f"{BASE}/api/v2/direct-download?file_id={fid}"
    req = urllib.request.Request(url, headers=headers({"Range": f"bytes={start}-{end}", "Accept-Encoding": "identity"}))
    r = OPENER.open(req, timeout=60)
    if r.status == 200 and start > 0:
        r.close()
        raise OSError("the address in front of Silo does not support seeking")
    return r


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        e = sys.exc_info()[1]
        if not isinstance(e, OSError):  # a player hanging up is normal
            log("error:", repr(e))


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    index = None

    def log_message(self, *a):
        pass

    def reply(self, code, body=b"", ctype="text/plain", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def path_key(self):
        return urllib.parse.unquote(urllib.parse.urlsplit(self.path).path).strip("/")

    def lookup(self, key):
        tree = self.index.tree
        if key in tree:
            return "dir"
        parent, _, name = key.rpartition("/")
        return tree.get(parent, {}).get(name)

    def do_OPTIONS(self):
        self.reply(200, extra={"DAV": "1", "Allow": "OPTIONS, GET, HEAD, PROPFIND"})

    def do_PROPFIND(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n:
            self.rfile.read(n)
        if not self.index.ready:
            return self.reply(503, b"first sync still running")
        key = self.path_key()
        hit = self.lookup(key)
        if hit is None:
            return self.reply(404)
        rows = [(key, None if hit == "dir" else hit)]
        if hit == "dir" and self.headers.get("Depth", "1") != "0":
            rows += [((key + "/" if key else "") + n, v) for n, v in sorted(self.index.tree[key].items())]
        out = ['<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">']
        for path, f in rows:
            href = "/" + urllib.parse.quote(path) + ("/" if f is None and path else "")
            # A fixed date per file id: the scanner re-reads a file only if it really changed.
            when = email.utils.formatdate(1577836800 + (int(f[0]) if f else 0), usegmt=True)
            kind = "<D:resourcetype/><D:getcontentlength>%d</D:getcontentlength>" % f[1] if f else \
                "<D:resourcetype><D:collection/></D:resourcetype>"
            out.append(f"<D:response><D:href>{escape(href)}</D:href><D:propstat><D:prop>"
                       f"<D:displayname>{escape(path.rpartition('/')[2])}</D:displayname>{kind}"
                       f"<D:getlastmodified>{when}</D:getlastmodified></D:prop>"
                       "<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>")
        out.append("</D:multistatus>")
        self.reply(207, "".join(out).encode(), "application/xml; charset=utf-8")

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        key = self.path_key()
        if key == ".status":
            i = self.index
            return self.reply(200, json.dumps({"ready": i.ready, "summary": i.summary(), "last_ok": i.last_ok,
                                               "error": i.last_error}).encode(), "application/json")
        if key == ".sync":
            self.index.wake.set()
            return self.reply(200, b"ok")
        hit = self.lookup(key)
        if hit is None or hit == "dir":
            return self.reply(404 if hit is None else 405)
        fid, size = hit
        start, end, partial = 0, size - 1, False
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        if m and (m[1] or m[2]):
            partial = True
            if m[1]:
                start = int(m[1])
                end = min(int(m[2]), size - 1) if m[2] else size - 1
            else:
                start = max(0, size - int(m[2]))
            if start >= size or end < start:
                return self.reply(416, extra={"Content-Range": f"bytes */{size}"})
        upstream = None
        if self.command == "GET":
            try:
                upstream = self.connect(fid, start, end)
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    self.index.mark_stale(fid)
                    self.index.wake.set()
                log(f"file {fid}: Silo answered {e.code}")
                return self.reply(404 if e.code == 404 else 502)
            except (OSError, http.client.HTTPException) as e:
                log(f"file {fid}: {e}")
                return self.reply(502)
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if upstream:
            self.pump(upstream, fid, start, end)

    def connect(self, fid, start, end):
        for attempt in range(4):
            try:
                return open_stream(fid, start, end)
            except urllib.error.HTTPError as e:
                if e.code not in (429, 500, 502, 503, 504) or attempt == 3:
                    raise
            except (OSError, http.client.HTTPException):
                if attempt == 3:
                    raise
            time.sleep(1 + attempt)

    def pump(self, up, fid, pos, end):
        """Pass bytes through; if the link to Silo drops, carry on from the same byte."""
        drops = 0
        while pos <= end:
            try:
                data = up.read1(min(CHUNK, end - pos + 1))
                if not data:
                    raise OSError("stream ended early")
            except (OSError, http.client.HTTPException) as e:
                up.close()
                drops += 1
                if drops > 5:
                    log(f"file {fid}: gave up after repeated drops ({e})")
                    self.close_connection = True
                    return
                try:
                    up = self.connect(fid, pos, end)
                except (OSError, http.client.HTTPException):
                    self.close_connection = True
                    return
                continue
            drops = 0
            try:
                self.wfile.write(data)
            except OSError:  # player stopped or skipped
                up.close()
                self.close_connection = True
                return
            pos += len(data)
        up.close()


def check():
    """Used by the installer: tests the address, the key, and real streaming."""
    try:
        pick_profile()
        page = None
        for kind in ("movie", "series"):
            page = api("/catalog", type=kind, limit=5)
            for it in page["items"]:
                for path, fid, size in (movie_files if kind == "movie" else series_files)(it):
                    mid = size // 2
                    r = open_stream(fid, mid, min(size - 1, mid + 65535))
                    got = len(r.read(1024))
                    r.close()
                    if got:
                        print("OK: Silo answers, and a test file streams and seeks.")
                        return 0
        print("PROBLEM: connected, but no playable movies or shows were found for that account.")
    except ApiError as e:
        hint = {401: "the API key was not accepted", 403: "that key is not allowed to do this (use an unscoped key)",
                404: "no Silo API at that address (is it the address you open Silo with?)"}.get(e.status, "")
        print("PROBLEM:", hint or e)
    except urllib.error.HTTPError as e:
        if e.code == 403:
            print("PROBLEM: Silo lists the library but will not hand over the video files.")
            print("In your SILO server: Admin > Settings > Downloads, switch on \"Allow downloads\", save, then try again.")
        else:
            print(f"PROBLEM: the library loads but Silo refused to stream a file (error {e.code}).")
    except (OSError, http.client.HTTPException) as e:
        print("PROBLEM: the library loads but streaming failed:", e)
    return 1


if __name__ == "__main__":
    if not BASE or not KEY:
        sys.exit("SILO_URL and SILO_API_KEY must be set")
    if sys.argv[1:] == ["check"]:
        sys.exit(check())
    Handler.index = Index()
    threading.Thread(target=Handler.index.loop, daemon=True).start()
    log(f"bridge listening on 127.0.0.1:{PORT}")
    Server(("127.0.0.1", PORT), Handler).serve_forever()
BRIDGE_EOF

cat > "$LINK/setup.py" <<'SETUP_EOF'
"""Creates the first Omnimedia admin and its two libraries, on this machine only."""
import json, os, sys, urllib.error, urllib.request

BASE = "http://127.0.0.1:%s/api/v2" % os.environ["PORT"]


def call(method, path, body=None, token=None):
    h = {"Accept": "application/json"}
    if body is not None:
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = "Bearer " + token
    r = urllib.request.Request(BASE + path, method=method, headers=h,
                               data=None if body is None else json.dumps(body).encode())
    with urllib.request.urlopen(r, timeout=60) as resp:
        raw = resp.read()
    return json.loads(raw) if raw else {}


if sys.argv[1] == "needed":
    sys.exit(0 if call("GET", "/system/setup")["needs_setup"] else 1)
try:
    u = os.environ["ADMIN_USER"]
    token = call("POST", "/auth/setup", {"username": u, "email": os.environ["ADMIN_EMAIL"],
                 "password": os.environ["ADMIN_PASS"], "create_default_profile": True,
                 "default_profile_name": u})["access_token"]
    for name, kind in (("Movies", "movies"), ("TV Shows", "series")):
        lib = call("POST", "/libraries", {"name": name, "type": kind, "realtime_monitoring": False,
                   "paths": ["/mnt/silo-link/media/" + name]}, token)
        try:
            call("POST", "/scan", {"library_id": str(lib["id"])}, token)
        except urllib.error.HTTPError as e:
            if e.code != 409:  # 409: a scan is already on its way
                raise
except urllib.error.HTTPError as e:
    sys.exit("Omnimedia said: " + e.read(500).decode("utf-8", "replace"))
SETUP_EOF

say "Linking to your Silo server"
write_env() {
  ( umask 077; printf 'SILO_URL=%s\nSILO_API_KEY=%s\nSILO_PROFILE_ID=\nSYNC_MINUTES=30\n' "$1" "$2" > "$ENVF" )
  chmod 600 "$ENVF"
}
if [ -f "$ENVF" ] && [ "${1:-}" != "--relink" ]; then
  echo "Keeping the saved Silo link (run with --relink to change it)."
else
  while :; do
    url="${SILO_URL:-$(ask 'Silo address (the one you open in your browser, e.g. https://silo.example.com): ')}"
    key="${SILO_API_KEY:-$(hide 'Silo API key (starts with sa_, stays hidden while you paste): ')}"
    case "$url" in http://*|https://*) ;; *) url="https://$url" ;; esac
    url="$(printf '%s' "$url" | sed -E 's#^(https?://[^/]+).*#\1#')"
    [[ "$url$key" =~ ^[A-Za-z0-9._:/~+=-]+$ ]] || { echo "That has characters I did not expect, try again."; unset SILO_URL SILO_API_KEY; continue; }
    echo "Testing..."
    if SILO_URL="$url" SILO_API_KEY="$key" python3 "$LINK/bridge.py" check; then write_env "$url" "$key"; break; fi
    [ -z "${SILO_URL:-}" ] || die "fix the problem above and run it again"
    echo "Let's try that again (Ctrl+C to stop)."
  done
fi

cat > /etc/systemd/system/silo-link.service <<UNIT
[Unit]
Description=Silo link (streams from the Silo server, stores no video)
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=$ENVF
ExecStart=/usr/bin/python3 $LINK/bridge.py
Restart=always
RestartSec=5
StateDirectory=silo-link
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT

# --vfs-cache-mode off is the line that keeps video off this disk.
cat > /etc/systemd/system/silo-mount.service <<UNIT
[Unit]
Description=Silo library as a read-only folder
After=silo-link.service
Requires=silo-link.service
Before=docker.service

[Service]
Type=notify
ExecStartPre=-/usr/bin/fusermount3 -uz $MNT/media
ExecStart=/usr/bin/rclone mount :webdav: $MNT/media \\
  --config /dev/null --webdav-url http://127.0.0.1:9790 --webdav-vendor other \\
  --read-only --allow-other --vfs-cache-mode off \\
  --buffer-size 32M --vfs-read-chunk-size 64M --vfs-read-chunk-size-limit 1G \\
  --dir-cache-time 1m --poll-interval 0 --timeout 2m --umask 022
ExecStop=-/usr/bin/fusermount3 -uz $MNT/media
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable silo-link silo-mount >/dev/null 2>&1
systemctl restart silo-link
sleep 2
systemctl restart silo-mount

say "Reading your Silo library (a big one can take a while the first time)"
for i in $(seq 1 720); do
  st="$(curl -fsS http://127.0.0.1:9790/.status 2>/dev/null || true)"
  case "$st" in *'"ready": true'*) break ;; esac
  [ "$i" -lt 720 ] || die "Silo did not finish listing within an hour. See: journalctl -u silo-link"
  sleep 5
done
printf '%s' "$st" | python3 -c 'import json,sys; print(json.load(sys.stdin)["summary"])'

say "Starting Omnimedia"
cd "$DIR"
if [ ! -f .env ]; then
  ( umask 077
    { echo "SECRET_KEY=$(openssl rand -base64 48 | tr -d '\n')"
      echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
      echo "OMNI_PORT=$PORT"
      echo "OMNI_IMAGE=$IMAGE"; } > .env )
fi
PORT="$(sed -n 's/^OMNI_PORT=//p' .env)"
cat > docker-compose.yml <<'COMPOSE_EOF'
name: omnimedia
x-logs: &logs
  driver: json-file
  options: { max-size: "10m", max-file: "3" }
services:
  postgres:
    image: pgvector/pgvector:pg18
    restart: unless-stopped
    shm_size: 1gb
    logging: *logs
    environment:
      POSTGRES_USER: silo
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: silo
    volumes: ["./data/postgres:/var/lib/postgresql"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U silo"]
      interval: 5s
      timeout: 3s
      retries: 20
  redis:
    image: redis:alpine
    restart: unless-stopped
    logging: *logs
    volumes: ["./data/redis:/data"]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10
  omnimedia:
    image: ${OMNI_IMAGE}
    restart: unless-stopped
    logging: *logs
    environment:
      MODE: integrated
      PORT: "8080"
      JF_PORT: "8096"
      SECRET_KEY: ${SECRET_KEY}
      DATABASE_URL: postgres://silo:${POSTGRES_PASSWORD}@postgres:5432/silo?sslmode=disable
      REDIS_URL: redis://redis:6379
      SILO_PLUGIN_CACHE_DIR: /var/lib/silo/plugins
      POSTGRES_TUNE: auto
      POSTGRES_TUNE_MEMORY_BUDGET_PERCENT: "35"
    ports:
      - "${OMNI_PORT}:8080"
      - "8096:8096"
    volumes:
      # rslave: the folder comes back by itself if the link restarts
      - /mnt/silo-link:/mnt/silo-link:ro,rslave
      - ./data/plugins:/var/lib/silo/plugins
      - ./data/artwork:/var/lib/silo/artwork
      - ./data/compat:/var/lib/silo/compat
      - ./data/transcode:/tmp/silo-transcode
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }
COMPOSE_EOF
docker compose pull -q || echo "Could not check for a newer version; using the copy already here."
docker compose up -d
for i in $(seq 1 120); do
  curl -fsS "http://127.0.0.1:$PORT/api/v2/system/setup" >/dev/null 2>&1 && break
  [ "$i" -lt 120 ] || die "Omnimedia did not start. See: omni logs"
  sleep 3
done

export PORT
if python3 "$LINK/setup.py" needed; then
  say "Create your Omnimedia admin login"
  while :; do
    ADMIN_USER="${OMNI_ADMIN_USER:-$(ask 'Username: ')}"
    ADMIN_EMAIL="${OMNI_ADMIN_EMAIL:-$(ask 'Email: ')}"
    ADMIN_PASS="${OMNI_ADMIN_PASS:-$(hide 'New password (8 or more characters, hidden): ')}"
    export ADMIN_USER ADMIN_EMAIL ADMIN_PASS
    if python3 "$LINK/setup.py" create; then break; fi
    python3 "$LINK/setup.py" needed || die "the login was made but the libraries were not. Add them in Omnimedia: /mnt/silo-link/media/Movies and /mnt/silo-link/media/TV Shows"
    [ -z "${OMNI_ADMIN_PASS:-}" ] || die "could not create the admin login"
  done
  unset ADMIN_PASS
fi

cat > /usr/local/bin/omni <<'OMNI_EOF'
#!/usr/bin/env bash
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
cd /opt/omnimedia
case "${1:-status}" in
  status)
    for s in silo-link silo-mount; do printf '%-12s %s\n' "$s" "$(systemctl is-active $s)"; done
    curl -fsS http://127.0.0.1:9790/.status | python3 -c 'import json,sys,time
d=json.load(sys.stdin); print(d["summary"]); print("last sync: %d min ago" % ((time.time()-d["last_ok"])/60) if d["last_ok"] else "first sync running")
if d["error"]: print("problem:", d["error"])'
    docker compose ps --format 'table {{.Service}}\t{{.Status}}'; df -h / | tail -1 | awk '{print "disk: "$3" used, "$4" free"}' ;;
  sync)   curl -fsS http://127.0.0.1:9790/.sync >/dev/null && echo "Checking Silo for new titles. Then press Scan on the library in Omnimedia." ;;
  logs)   journalctl -u silo-link -n 30 --no-pager; docker compose logs --tail 60 omnimedia ;;
  disk)   df -h /; du -sh /opt/omnimedia/data/* /var/lib/silo-link ;;
  update) docker compose pull && docker compose up -d && docker image prune -f ;;
  clean)  find data/transcode -mindepth 1 -type f -mmin +1440 -delete; find data/transcode -mindepth 1 -type d -empty -mmin +1440 -delete ;;
  *) echo "omni status | sync | logs | disk | update | clean" ;;
esac
OMNI_EOF
chmod +x /usr/local/bin/omni
echo '15 5 * * * root /usr/local/bin/omni clean >/dev/null 2>&1' > /etc/cron.d/omnimedia-clean

ip="$(curl -4fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
say "Done. Open http://$ip:$PORT and press play."
echo "Titles appear as the first scan works through your library."
echo "Handy commands: omni status, omni sync, omni disk, omni update"
