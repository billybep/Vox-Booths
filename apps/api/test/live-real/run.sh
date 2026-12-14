#!/usr/bin/env bash
# Live booths against a REAL LiveKit server (no LiveKit Cloud account needed): downloads the official livekit-server
# release, runs it on 127.0.0.1 with a throwaway key, makes tokens with apps/api/src/lib/livekit.ts and drives two
# Chromium pages with a fake camera through livekit-client (the same calls as src/seller/Live.tsx and
# src/features/live.tsx). Checks publish/subscribe grants, hidden viewers, room isolation and a forged token.
# Needs: bun, node with playwright, network access to github.com. Everything is deleted at the end.
#   bash apps/api/test/live-real/run.sh        (from the repository root)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../../../.." && pwd)"
LK_VERSION=${LK_VERSION:-1.9.1}
W=$(mktemp -d); export VBX_LK_WORK=$W
cleanup(){ [ -n "${PID:-}" ] && kill "$PID" 2>/dev/null || true; rm -rf "$W"; }
trap cleanup EXIT
curl -fsSL -o "$W/lk.tgz" "https://github.com/livekit/livekit/releases/download/v$LK_VERSION/livekit_${LK_VERSION}_linux_amd64.tar.gz"
tar xzf "$W/lk.tgz" -C "$W" livekit-server
openssl rand -hex 24 > "$W/secret"
cat > "$W/lk.yaml" <<Y
port: 7880
bind_addresses: ["127.0.0.1"]
rtc: { tcp_port: 7881, port_range_start: 50000, port_range_end: 50100, use_external_ip: false, node_ip: 127.0.0.1 }
keys: { APIvoxtest: $(cat "$W/secret") }
logging: { level: warn }
Y
"$W/livekit-server" --config "$W/lk.yaml" > "$W/lk.log" 2>&1 & PID=$!
for _ in $(seq 1 30); do curl -fs http://127.0.0.1:7880/ >/dev/null && break; sleep 0.5; done
echo "livekit-server $("$W/livekit-server" --version | awk '{print $3}')"
(cd "$HERE" && bun tokens.ts)
(cd "$ROOT/apps/web" && NODE_PATH="$ROOT/node_modules${NODE_PATH:+:$NODE_PATH}" node "$HERE/check.cjs")
