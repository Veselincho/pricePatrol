#!/usr/bin/env bash
# Optional VPNGate provider for the check workflow.
#
# Creates an isolated network namespace containing an OpenVPN client
# (connecting to a volunteer VPNGate server) and a tinyproxy bound to the
# namespace side of a veth pair. The main namespace routing is untouched:
# the checker reaches the tunnel only as an ordinary HTTP proxy at
# http://10.200.0.2:3128 (written to $GITHUB_OUTPUT as proxy_url).
#
# Tries up to VPNGATE_MAX_TRIES candidates (default 4). A candidate is
# accepted only when the tunnel completes and the exit IP changes;
# when tracked products currently need the proxy route (latest error
# or Always mode), at least one of their homepages must also produce
# any HTTP response through the tunnel within 15 seconds. The smoke
# status itself is only a diagnostic: a curl 403/511 does not predict
# the Camoufox result, so the monitor remains the per-product judge.
# VPNGATE_SMOKE_URL overrides that smoke list with a single URL.
# Exits non-zero when no candidate passes; the workflow step is
# continue-on-error and the monitor then falls back to the PROXY_URL
# secret when one is configured.
set -u

NS_NAME=vpnproxy
HOST_IF=vphost
NS_IF=vpns
HOST_IP=10.200.0.1
NS_IP=10.200.0.2
WORK=/tmp/vpngate-setup
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
MAX_TRIES="${VPNGATE_MAX_TRIES:-4}"
UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"

mkdir -p "$WORK"
log() { echo "[vpngate] $*"; }

log "installing openvpn + tinyproxy"
sudo apt-get update -qq
sudo apt-get install -y -qq openvpn tinyproxy iproute2 >/dev/null 2>&1 || true
command -v openvpn >/dev/null || { log "openvpn install failed"; exit 1; }
command -v tinyproxy >/dev/null || { log "tinyproxy install failed"; exit 1; }

BASELINE=$(curl -s --max-time 10 https://api.ipify.org?format=json | sed -n 's/.*"ip":"\([^"]*\)".*/\1/p')
log "baseline exit=$BASELINE"
[ -n "$BASELINE" ] || { log "no baseline connectivity"; exit 1; }

log "fetching VPNGate server list"
curl -sL --max-time 30 "https://www.vpngate.net/api/iphone/" -o "$WORK/api.csv" || { log "server list fetch failed"; exit 1; }

python3 - "$WORK" <<'PY'
import base64, json, sys
work = sys.argv[1]
rank = {"RO": 0, "NL": 0, "DE": 1, "FR": 2, "PL": 2, "GB": 2, "US": 3, "JP": 4, "KR": 4}
rows = []
with open(f"{work}/api.csv", encoding="utf-8", errors="ignore") as f:
    for line in f:
        if not line.strip() or line.startswith("*") or line.startswith("#"):
            continue
        parts = line.rstrip("\n").split(",")
        if len(parts) < 10:
            continue
        try:
            score = int(parts[2]); speed = int(parts[4] or 0)
        except ValueError:
            continue
        rows.append({"ip": parts[1], "score": score, "speed": speed,
                     "country": parts[6], "sessions": parts[7], "config_b64": parts[-1].strip()})
rows.sort(key=lambda r: (rank.get(r["country"], 5), -r["score"]))
picked, seen = [], set()
for r in rows:
    if r["country"] in seen:
        continue
    seen.add(r["country"])
    picked.append(r)
    if len(picked) >= 8:
        break
manifest = []
for i, r in enumerate(picked):
    try:
        cfg = base64.b64decode(r["config_b64"]).decode("utf-8", "ignore")
    except Exception:
        continue
    if "remote" not in cfg and "client" not in cfg:
        continue
    path = f"{work}/cand-{len(manifest)}.ovpn"
    with open(path, "w") as f:
        f.write(cfg)
    manifest.append({"country": r["country"], "ip": r["ip"], "score": r["score"],
                     "speedMbps": round(r["speed"] / 1e6), "sessions": r["sessions"], "config": path})
with open(f"{work}/manifest.json", "w") as f:
    json.dump(manifest, f, indent=2)
for m in manifest:
    print(f"[vpngate] candidate country={m['country']} ip={m['ip']} score={m['score']} speedMbps={m['speedMbps']} sessions={m['sessions']}")
PY

printf "vpn\nvpn\n" > "$WORK/auth.txt"
chmod 600 "$WORK/auth.txt"
printf "nameserver 1.1.1.1\nnameserver 8.8.8.8\n" > "$WORK/resolv.conf"

# Ubuntu's tinyproxy AppArmor profile only allows the standard
# package paths, so keep config/log/pid out of $WORK.
sudo install -d -o tinyproxy -g tinyproxy -m 0755 /var/log/tinyproxy /var/run/tinyproxy
sudo tee /etc/tinyproxy/tinyproxy.conf >/dev/null <<EOF
User tinyproxy
Group tinyproxy
Port 3128
Listen $NS_IP
Timeout 60
MaxClients 10
DisableViaHeader Yes
ConnectPort 443
ConnectPort 80
LogLevel Info
LogFile "/var/log/tinyproxy/tinyproxy.log"
PidFile "/var/run/tinyproxy/tinyproxy.pid"
EOF

EGRESS_IF=""

cleanup_ns() {
  sudo pkill -x tinyproxy 2>/dev/null || true
  sudo pkill -x openvpn 2>/dev/null || true
  if [ -n "$EGRESS_IF" ]; then
    sudo iptables -t nat -D POSTROUTING -s 10.200.0.0/24 -o "$EGRESS_IF" -j MASQUERADE 2>/dev/null || true
    sudo iptables -D FORWARD -i "$EGRESS_IF" -o "$HOST_IF" -d 10.200.0.0/24 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || true
    sudo iptables -D FORWARD -i "$HOST_IF" -o "$EGRESS_IF" -s 10.200.0.0/24 -j ACCEPT 2>/dev/null || true
  fi
  sudo ip link delete "$HOST_IF" 2>/dev/null || true
  sudo ip netns delete "$NS_NAME" 2>/dev/null || true
}

setup_ns() {
  cleanup_ns
  sudo ip netns add "$NS_NAME" || return 1
  sudo ip link add "$HOST_IF" type veth peer name "$NS_IF" || return 1
  sudo ip link set "$NS_IF" netns "$NS_NAME" || return 1
  sudo ip addr add "$HOST_IP/24" dev "$HOST_IF" || return 1
  sudo ip link set "$HOST_IF" up || return 1
  sudo ip netns exec "$NS_NAME" ip addr add "$NS_IP/24" dev "$NS_IF" || return 1
  sudo ip netns exec "$NS_NAME" ip link set "$NS_IF" up || return 1
  sudo ip netns exec "$NS_NAME" ip link set lo up || return 1
  # Bootstrap route: inside the namespace there is no path to the VPN
  # server itself yet. Default via the host side of the veth pair, with
  # host forwarding + MASQUERADE for this /24 only. OpenVPN's pushed
  # redirect-gateway later installs more specific routes via tun0 for
  # data traffic, while the connected veth /24 still reaches tinyproxy.
  EGRESS_IF=$(ip route show default | sed -n 's/.*dev \([A-Za-z0-9._-]*\).*/\1/p' | head -n 1)
  [ -n "$EGRESS_IF" ] || return 1
  sudo sysctl -w net.ipv4.ip_forward=1 >/dev/null || return 1
  sudo iptables -t nat -A POSTROUTING -s 10.200.0.0/24 -o "$EGRESS_IF" -j MASQUERADE || return 1
  # Hosted images commonly DROP forwarded packets via Docker/ufw chains;
  # MASQUERADE alone is not enough without explicit FORWARD accepts.
  sudo iptables -I FORWARD 1 -i "$HOST_IF" -o "$EGRESS_IF" -s 10.200.0.0/24 -j ACCEPT || return 1
  sudo iptables -I FORWARD 1 -i "$EGRESS_IF" -o "$HOST_IF" -d 10.200.0.0/24 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT || return 1
  sudo ip netns exec "$NS_NAME" ip route add default via "$HOST_IP" dev "$NS_IF" || return 1
  BOOTSTRAP_EXIT=$(sudo ip netns exec "$NS_NAME" curl -s --max-time 8 https://1.1.1.1/cdn-cgi/trace | sed -n 's/^ip=//p' | head -n 1)
  echo "[vpngate] bootstrap exit via namespace: ${BOOTSTRAP_EXIT:-FAIL} (baseline $BASELINE)"
}

start_openvpn() {
  # $1 = cleaned config path; log file ends up root-owned, read via sudo.
  rm -f "$WORK/openvpn.log"
  sudo ip netns exec "$NS_NAME" unshare -m sh -c \
    'mount --bind "$1" /etc/resolv.conf && exec openvpn --config "$2" --auth-user-pass "$3" --connect-retry-max 1 --daemon --log "$4"' \
    dummy "$WORK/resolv.conf" "$1" "$WORK/auth.txt" "$WORK/openvpn.log" >/dev/null 2>&1 || return 1
}

start_tinyproxy() {
  # tinyproxy drops to its own user; its log/pid files must be writable
  # by that user inside the runner-owned work directory.
  chmod 777 "$WORK" 2>/dev/null || true
  touch "$WORK/tinyproxy.log" "$WORK/tinyproxy.pid" 2>/dev/null || true
  chmod 666 "$WORK/tinyproxy.log" "$WORK/tinyproxy.pid" 2>/dev/null || true
  sudo ip netns exec "$NS_NAME" unshare -m sh -c \
    'mount --bind "$1" /etc/resolv.conf && exec tinyproxy -c "$2"' \
    dummy "$WORK/resolv.conf" "/etc/tinyproxy/tinyproxy.conf" >"$WORK/tinyproxy-start.log" 2>&1 || return 1
}

wait_tunnel() {
  for _ in $(seq 1 12); do
    if sudo grep -q "Initialization Sequence Completed" "$WORK/openvpn.log" 2>/dev/null; then
      return 0
    fi
    pgrep -x openvpn >/dev/null || return 1
    sleep 2
  done
  return 1
}

dump_logs() {
  sudo tail -n 6 "$WORK/openvpn.log" 2>/dev/null | sed 's/^/[openvpn] /' || true
  sudo tail -n 6 /var/log/tinyproxy/tinyproxy.log 2>/dev/null | sed 's/^/[tinyproxy] /' || true
  sed 's/^/[tinyproxy-start] /' "$WORK/tinyproxy-start.log" 2>/dev/null || true
}

# Smoke list: explicit override, else homepages of tracked products
# that currently need the proxy (see select-smoke-hosts.py). Empty
# means generic tunnel health only.
if [ -n "${VPNGATE_SMOKE_URL:-}" ]; then
  printf '%s\n' "$VPNGATE_SMOKE_URL" > "$WORK/smoke-hosts.txt"
  log "smoke override: $VPNGATE_SMOKE_URL"
else
  python3 "$SCRIPT_DIR/select-smoke-hosts.py" "$REPO_ROOT/data/prices.json" "$WORK/smoke-hosts.txt" || : > "$WORK/smoke-hosts.txt"
  if [ -s "$WORK/smoke-hosts.txt" ]; then
    log "smoke hosts: $(tr '\n' ' ' < "$WORK/smoke-hosts.txt")"
  else
    log "smoke hosts: none (generic tunnel check only)"
  fi
fi

CAND_COUNT=$(python3 -c "import json;print(len(json.load(open('$WORK/manifest.json'))))")
[ "$CAND_COUNT" -gt 0 ] || { log "no candidates"; exit 1; }
TRIES=$MAX_TRIES
[ "$TRIES" -lt "$CAND_COUNT" ] || TRIES=$CAND_COUNT

for i in $(seq 0 $((TRIES - 1))); do
  META=$(python3 -c "import json;m=json.load(open('$WORK/manifest.json'))[$i];print(m['country'],m['ip'],m['score'],m['sessions'])")
  log "candidate $i: $META"
  setup_ns || { log "namespace setup failed"; cleanup_ns; continue; }

  grep -vE '^[[:space:]]*(auth-user-pass|daemon)([[:space:]]|$)' "$WORK/cand-$i.ovpn" > "$WORK/cand-$i.clean.ovpn" || true

  if ! start_openvpn "$WORK/cand-$i.clean.ovpn" || ! wait_tunnel; then
    log "tunnel failed"
    dump_logs
    cleanup_ns
    continue
  fi

  if ! start_tinyproxy; then
    log "tinyproxy start failed"
    dump_logs
    cleanup_ns
    continue
  fi

  EXIT_IP=$(curl -s --max-time 10 -x "http://$NS_IP:3128" https://api.ipify.org?format=json | sed -n 's/.*"ip":"\([^"]*\)".*/\1/p')
  if [ -z "$EXIT_IP" ] || [ "$EXIT_IP" = "$BASELINE" ]; then
    log "exit check failed exit=$EXIT_IP"
    dump_logs
    cleanup_ns
    continue
  fi

  CLASS_LINE=$(curl -s --max-time 10 "http://ip-api.com/json/$EXIT_IP?fields=status,countryCode,isp,as,mobile,proxy,hosting,query" || true)
  log "tunnel OK exit=$EXIT_IP class=$CLASS_LINE"

  # Site smoke: reachability evidence only. Any HTTP response within
  # the time budget counts; status codes from curl do not predict the
  # Camoufox outcome (sites answer curl and browsers differently), so
  # a fast 403/511 must not reject an otherwise working tunnel.
  SMOKE_OK=0
  if [ -s "$WORK/smoke-hosts.txt" ]; then
    while IFS= read -r SMOKE_URL_ONE || [ -n "$SMOKE_URL_ONE" ]; do
      [ -n "$SMOKE_URL_ONE" ] || continue
      SMOKE=$(curl -sL --max-time 20 --connect-timeout 6 -A "$UA" -x "http://$NS_IP:3128" -o /dev/null -w "%{http_code}:%{time_total}" "$SMOKE_URL_ONE" 2>/dev/null || true)
      SMOKE_CODE=$(echo "$SMOKE" | cut -d: -f1)
      SMOKE_TIME=$(echo "$SMOKE" | cut -d: -f2)
      log "smoke $SMOKE_URL_ONE -> code=$SMOKE_CODE time=${SMOKE_TIME}s"
      if [ -n "$SMOKE_CODE" ] && [ "$SMOKE_CODE" != "000" ] && awk "BEGIN{exit !($SMOKE_TIME <= 15)}" 2>/dev/null; then
        SMOKE_OK=1
      fi
    done < "$WORK/smoke-hosts.txt"
    if [ "$SMOKE_OK" != "1" ]; then
      log "candidate rejected: no relevant site reachable through tunnel"
      dump_logs
      cleanup_ns
      continue
    fi
  fi

  log "ready proxy=http://$NS_IP:3128 exit=$EXIT_IP"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "proxy_url=http://$NS_IP:3128" >> "$GITHUB_OUTPUT"
  fi
  exit 0
done

log "all candidates failed"
exit 1
