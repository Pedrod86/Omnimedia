#!/usr/bin/env bash
# Silo pass-through installer, for Ubuntu. By Pedrod86.
# People open this server's address and get your Silo server, live.
# Nothing is copied: no videos, posters or library lists are kept here.
# Safe to run again, for example to change the Silo address or add a domain.
set -euo pipefail

CONF=/etc/caddy/Caddyfile
SAVED=/etc/silo-pass.conf
PORT="${PASS_PORT:-8090}"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
ask() { local v; read -rp "$1" v </dev/tty; printf '%s' "$v"; }

[ "$(id -u)" = 0 ] || die "run it with sudo: sudo bash install.sh"
command -v apt-get >/dev/null || die "this is made for Ubuntu"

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

say "Setting up the pass-through"
url_re="$(printf '%s' "$url" | sed 's/[.]/[.]/g')"
if [ -f "$CONF" ] && ! grep -q 'silo pass-through' "$CONF"; then cp "$CONF" "$CONF.before-silo"; fi
cat > "$CONF" <<CADDY
# silo pass-through, written by install.sh
$site {
	# Live updates: this address counts as Silo's own; other websites do not.
	@own expression \`{http.request.header.Origin} == {http.request.scheme} + "://" + {http.request.hostport}\`
	request_header @own Origin "$url"
	reverse_proxy $url {
		# Send video on as it arrives; never save it here.
		flush_interval -1
		header_up Host {upstream_hostport}
		header_up -X-Forwarded-Host
		header_up -X-Forwarded-Proto
		header_down Location "^$url_re(/.*)?\$" "\$1"
		$cookie
	}
}
CADDY
caddy validate --config "$CONF" --adapter caddyfile >/tmp/silo-pass.log 2>&1 || { cat /tmp/silo-pass.log; die "the web server did not accept its settings"; }
printf 'SILO_URL=%s\n' "$url" > "$SAVED"
systemctl enable caddy >/dev/null 2>&1
systemctl restart caddy || die "the web server did not start. See: journalctl -u caddy -n 30"

if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  if [ -n "$domain" ]; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; else ufw allow "$PORT/tcp" >/dev/null; fi
fi

for i in $(seq 1 30); do
  if is_silo "$test_url"; then
    say "Done. Your address is: $open"
    echo "Put that in OmniPlay and sign in with a login from your Silo server."
    exit 0
  fi
  sleep 2
done
die "it started but Silo did not come through. See: journalctl -u caddy -n 30"
