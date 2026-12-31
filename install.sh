#!/usr/bin/env bash
# Silo pass-through installer, for Ubuntu. By Pedrod86.
# People open this server's address and get your Silo server, live.
# Nothing is copied: no videos, posters or library lists are kept here.
# Silo only sees this server's IP address, so its limits on sign-ins and requests
# per address are shared by everyone who comes through here.
# Safe to run again, for example to change the Silo address or add a domain.
#
# PASS_UI=omnimedia shows Omnimedia's own screens (Save to Home and so on) while
# everything behind them still comes live from Silo. Run it again to update them.
# PASS_UI=silo goes back to Silo's screens. Your last choice is remembered.
#
# /tv and /phone on this server's address download the newest OmniPlay app, for
# Downloader on a Firestick. A timer checks for a new release every hour.
set -euo pipefail

CONF=/etc/caddy/Caddyfile
SAVED=/etc/silo-pass.conf
PORT="${PASS_PORT:-8090}"
UI_DIR=/opt/omnimedia-web
LINKS=/etc/caddy/omniplay-links
SOURCE="${PASS_SOURCE:-https://codeload.github.com/Pedrod86/Omnimedia/tar.gz/refs/heads/main}"
NODE=v22.22.0
PNPM=10.32.1

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
ask() { local v; read -rp "$1" v </dev/tty; printf '%s' "$v"; }

[ "$(id -u)" = 0 ] || die "run it with sudo: sudo bash install.sh"
command -v apt-get >/dev/null || die "this is made for Ubuntu"

ui="${PASS_UI:-$(sed -n 's/^PASS_UI=//p' "$SAVED" 2>/dev/null | head -1 || true)}"
ui="${ui:-silo}"
case "$ui" in silo|omnimedia) ;; *) die "PASS_UI must be silo or omnimedia" ;; esac

old_url="$(sed -n 's/^SILO_URL=//p' "$SAVED" /etc/silo-link.env 2>/dev/null | head -1 || true)"

if [ -e /etc/systemd/system/silo-link.service ] || [ -e /etc/silo-link.env ]; then
  say "Removing the earlier library-reading version"
  systemctl disable --now silo-mount silo-link >/dev/null 2>&1 || true
  fusermount3 -uz /mnt/silo-link/media 2>/dev/null || true
  if [ -f /opt/omnimedia/docker-compose.yml ]; then
    (cd /opt/omnimedia && docker compose down) >/dev/null 2>&1 || true
    echo "Omnimedia was stopped. Its data is still in /opt/omnimedia."
  fi
  rm -f /etc/systemd/system/silo-link.service /etc/systemd/system/silo-mount.service \
        /etc/silo-link.env /etc/cron.d/omnimedia-clean /usr/local/bin/omni
  rm -rf /opt/silo-link /var/lib/silo-link
  systemctl daemon-reload
fi

say "Installing the web server"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq caddy curl python3 ca-certificates >/dev/null

is_silo() {
  curl -fsS --max-time 30 "$1/api/v2/system/setup" 2>/dev/null |
    python3 -c 'import json,sys; sys.exit(0 if "needs_setup" in json.load(sys.stdin) else 1)' 2>/dev/null
}

say "Your Silo server"
while :; do
  url="${SILO_URL:-}"
  if [ -z "$url" ]; then
    if [ -n "$old_url" ]; then
      url="$(ask "Silo address (press Enter to use $old_url): ")"; url="${url:-$old_url}"
    else
      url="$(ask 'Silo address (the one you open in your browser): ')"
    fi
  fi
  case "$url" in http://*|https://*) ;; *) url="https://$url" ;; esac
  url="$(printf '%s' "$url" | sed -E 's#^(https?://[^/]+).*#\1#')"
  if [[ "$url" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] && is_silo "$url"; then
    echo "OK: Silo answers at $url"; break
  fi
  echo "PROBLEM: I could not find a Silo server at $url"
  [ -z "${SILO_URL:-}" ] || die "check the address and run it again"
done

if [ -n "${PASS_DOMAIN+x}" ]; then domain="$PASS_DOMAIN"; else
  say "Your own web address (optional)"
  echo "If you have a domain pointed at this server, type it for a secure https address."
  echo "Otherwise just press Enter to use this server's IP address."
  domain="$(ask 'Domain (or Enter to skip): ')"
fi
domain="$(printf '%s' "$domain" | sed -E 's#^https?://##; s#[/:].*$##' | tr 'A-Z' 'a-z')"
ip="$(curl -4fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"

if [ -n "$domain" ]; then
  [[ "$domain" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || die "that does not look like a domain"
  [ "https://$domain" != "$url" ] || die "that is your Silo address; use a different domain for this server"
  getent ahostsv4 "$domain" | awk '{print $1}' | grep -qxF "$ip" ||
    die "$domain does not point at this server yet. Add an A record for it with the value $ip, wait a few minutes, then run this again (if you use Cloudflare, set it to DNS only)"
  site="$domain"; open="https://$domain"; test_url="https://$domain"; cookie=""
else
  site=":$PORT"; open="http://$ip:$PORT"; test_url="http://127.0.0.1:$PORT"
  cookie='header_down Set-Cookie "(?i)^(.*?);\s*Secure(.*)$" "$1$2"'
fi

# Builds Omnimedia's screens in a temporary folder and swaps them in only when
# the build worked, so a failure leaves the running site as it was.
build_ui() {
  local arch tmp free
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) die "Omnimedia's screens cannot be built on $(uname -m)" ;; esac
  # Save to Home needs this part of Silo's API; an older Silo answers 404.
  [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$url/api/v2/profile/sections/flags")" = 401 ] ||
    die "your Silo server is too old for Omnimedia's screens. Nothing was changed"
  free="$(df -Pm /var/tmp | awk 'NR==2 {print $4}')"
  [ "$free" -ge 3000 ] || die "building needs 3 GB of free disk space for a few minutes. Nothing was changed"
  tmp="$(mktemp -d /var/tmp/omnimedia-web.XXXXXX)"
  trap "rm -rf '$tmp'" EXIT
  echo "Downloading..."
  mkdir "$tmp/node" "$tmp/src"
  curl -fsSL "https://nodejs.org/dist/$NODE/node-$NODE-linux-$arch.tar.gz" -o "$tmp/node-$NODE-linux-$arch.tar.gz" || die "could not download Node.js"
  curl -fsSL "https://nodejs.org/dist/$NODE/SHASUMS256.txt" -o "$tmp/sums" || die "could not download Node.js"
  (cd "$tmp" && grep " node-$NODE-linux-$arch.tar.gz\$" sums | sha256sum -c --quiet -) || die "the Node.js download was damaged; run this again"
  tar -xzf "$tmp/node-$NODE-linux-$arch.tar.gz" -C "$tmp/node" --strip-components=1
  curl -fsSL "$SOURCE" | tar -xz -C "$tmp/src" --strip-components=1 || die "could not download Omnimedia"
  echo "Building (this can take several minutes)..."
  if ! (
    export HOME="$tmp" PATH="$tmp/node/bin:$PATH" CI=1
    cd "$tmp/src/web"
    npm install --global --prefix "$tmp/node" "pnpm@$PNPM"
    pnpm install --frozen-lockfile --store-dir "$tmp/store"
    NODE_OPTIONS=--max-old-space-size=3072 pnpm exec vite build
  ) >/tmp/omnimedia-web.log 2>&1 || [ ! -f "$tmp/src/web/dist/index.html" ]; then
    tail -n 15 /tmp/omnimedia-web.log
    die "the build failed (this server may need about 3 GB of free memory). Your site was not changed"
  fi
  rm -rf "$UI_DIR.new"
  cp -r "$tmp/src/web/dist" "$UI_DIR.new"
  chmod -R a+rX "$UI_DIR.new"
  rm -rf "$UI_DIR"
  mv "$UI_DIR.new" "$UI_DIR"
  rm -rf "$tmp"
  trap - EXIT
}

ui_block=""
if [ "$ui" = omnimedia ]; then
  say "Preparing Omnimedia's screens"
  build_ui
  # Same headers as internal/server/frontend.go; keep the policy in step with it.
  ui_block="$(cat <<CADDY
	@ui {
		method GET HEAD
		not path /api /api/*
	}
	handle @ui {
		root * $UI_DIR
		header X-Content-Type-Options nosniff
		@asset {
			path /assets/*
			file
		}
		handle @asset {
			header Cache-Control "public, max-age=31536000, immutable"
			file_server {
				precompressed br gzip
			}
		}
		handle /assets/* {
			respond 404
		}
		@static {
			file
			not path / /index.html
		}
		handle @static {
			header Cache-Control no-cache
			file_server
		}
		handle {
			rewrite * /index.html
			header Cache-Control no-cache
			header Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; img-src 'self' blob: data: http: https:; font-src 'self' blob: data:; media-src 'self' blob: http: https:; connect-src 'self' ws: wss: http: https:; worker-src 'self' blob:; frame-src 'self' blob: https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'"
			file_server
		}
	}
CADDY
)"
fi

say "Setting up the OmniPlay download addresses"
# The app's file names carry their version, so the newest ones are looked up and
# written as redirects. A failed lookup keeps the addresses that already work.
cat > /usr/local/bin/omniplay-links <<'SCRIPT'
#!/usr/bin/env python3
import json, os, re, subprocess, sys, urllib.request

LINKS = "/etc/caddy/omniplay-links"
REPO = "Pedrod86/silo-android"
RELEASES = f"https://github.com/{REPO}/releases"


def write(tv, phone):
    text = "".join(f"handle {path} {{\n\theader Cache-Control no-store\n\tredir {url} 302\n}}\n" for path, url in (("/tv", tv), ("/phone", phone)))
    old = open(LINKS).read() if os.path.exists(LINKS) else None
    if text == old:
        return False
    with open(LINKS + ".new", "w") as f:
        f.write(text)
    os.chmod(LINKS + ".new", 0o644)
    os.replace(LINKS + ".new", LINKS)
    return True


try:
    request = urllib.request.Request(f"https://api.github.com/repos/{REPO}/releases/latest", headers={"User-Agent": "omniplay-links"})
    with urllib.request.urlopen(request, timeout=20) as response:
        release = json.load(response)
    urls = [asset["browser_download_url"] for asset in release["assets"]]
    # Only this repository's own files: the address goes into the web server's settings.
    safe = re.compile(re.escape(RELEASES) + r"/download/[A-Za-z0-9._+-]+/[A-Za-z0-9._+-]+\.apk")
    urls = [url for url in urls if safe.fullmatch(url)]
    changed = write(next(u for u in urls if "-tv-" in u), next(u for u in urls if "-phone-" in u))
except Exception as error:
    print(f"Could not look up the newest OmniPlay: {error}", file=sys.stderr)
    if os.path.exists(LINKS):
        sys.exit(1)
    changed = write(f"{RELEASES}/latest", f"{RELEASES}/latest")
if changed and "--reload" in sys.argv:
    subprocess.run(["systemctl", "reload", "caddy"], check=True)
SCRIPT
chmod 755 /usr/local/bin/omniplay-links
/usr/local/bin/omniplay-links || true
cat > /etc/systemd/system/omniplay-links.service <<'UNIT'
[Unit]
Description=Point /tv and /phone at the newest OmniPlay
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/omniplay-links --reload
UNIT
cat > /etc/systemd/system/omniplay-links.timer <<'UNIT'
[Unit]
Description=Check hourly for a new OmniPlay

[Timer]
OnBootSec=5min
OnUnitActiveSec=1h
RandomizedDelaySec=5min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable omniplay-links.timer >/dev/null 2>&1 || true
systemctl restart omniplay-links.timer || true

say "Setting up the pass-through"
url_re="$(printf '%s' "$url" | sed 's/[.]/[.]/g')"
if [ -f "$CONF" ] && ! grep -q 'silo pass-through' "$CONF"; then cp "$CONF" "$CONF.before-silo"; fi
cat > "$CONF" <<CADDY
# silo pass-through, written by install.sh
$site {
	# Live updates: this address counts as Silo's own; other websites do not.
	@own expression \`{http.request.header.Origin} == {http.request.scheme} + "://" + {http.request.hostport}\`
	request_header @own Origin "$url"
	import $LINKS
	# No invitation links, invite codes or signing up through this address. The
	# same routes as internal/api/no_invitations.go; keep both in step.
	@signup_status {
		method GET HEAD
		path /api/v1/auth/signup /api/v2/auth/signup
	}
	handle @signup_status {
		header Content-Type application/json
		header Cache-Control no-store
		respond \`{"enabled":false}\` 200
	}
	@invites path /api/v1/invitations /api/v1/invitations/* /api/v2/invitations /api/v2/invitations/* /api/v1/admin/invitations /api/v1/admin/invitations/* /api/v2/admin/invitations /api/v2/admin/invitations/* /api/v1/admin/invite-codes /api/v1/admin/invite-codes/* /api/v2/admin/invite-codes /api/v2/admin/invite-codes/* /api/v1/auth/signup /api/v1/auth/signup/* /api/v2/auth/signup /api/v2/auth/signup/* /invite/* /signup
	handle @invites {
		header Cache-Control no-store
		respond "Invitations are turned off on this server." 404
	}
$ui_block
	handle {
		reverse_proxy $url {
			# Send video on as it arrives; never save it here.
			flush_interval -1
			header_up Host {upstream_hostport}
			header_up -X-Forwarded-Host
			header_up -X-Forwarded-Proto
			# Silo sees this server's address for everyone, never a viewer's own.
			header_up -X-Forwarded-For
			header_up -X-Real-IP
			header_up -Forwarded
			header_up -Via
			header_up -CF-Connecting-IP
			header_up -True-Client-IP
			header_up -X-Client-IP
			header_down Location "^$url_re(/.*)?\$" "\$1"
			$cookie
		}
	}
}
CADDY
caddy validate --config "$CONF" --adapter caddyfile >/tmp/silo-pass.log 2>&1 || { cat /tmp/silo-pass.log; die "the web server did not accept its settings"; }
printf 'SILO_URL=%s\nPASS_UI=%s\n' "$url" "$ui" > "$SAVED"
[ "$ui" = omnimedia ] || rm -rf "$UI_DIR"
systemctl enable caddy >/dev/null 2>&1
systemctl restart caddy || die "the web server did not start. See: journalctl -u caddy -n 30"

if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  if [ -n "$domain" ]; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; else ufw allow "$PORT/tcp" >/dev/null; fi
fi

for i in $(seq 1 30); do
  if is_silo "$test_url"; then
    say "Done. Your address is: $open"
    echo "Put that in OmniPlay and sign in with a login from your Silo server."
    echo "To install OmniPlay, type one of these into Downloader or a phone's browser:"
    echo "  TV or Firestick:  $open/tv"
    echo "  Phone or tablet:  $open/phone"
    exit 0
  fi
  sleep 2
done
die "it started but Silo did not come through. See: journalctl -u caddy -n 30"
