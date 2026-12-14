#!/usr/bin/env bash
# The Bazaar Day API (apps/api/src/routes/bazaar-days.ts) against a DISPOSABLE PostgreSQL cluster at migration 0016,
# connected as vb_app. Same disposable-cluster rules as verify-bazaar-day.sh: own cluster "vbx-bazaar-verify", own socket
# directory, 127.0.0.1 only on a random high port, deleted at the end; no hosted credentials are read.
# PGBIN selects the server binaries (default $HOME/pg17.11/bin). VBX_STOP_AT=0019 stops before 0020 (description and
# cancel reason) to check that the API still works without it; by default every migration is applied.
#   bash docs/database/audit/tools/verify-bazaar-day-api.sh        (from the repository root)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; B=${PGBIN:-$HOME/pg17.11/bin}
for v in DATABASE_URL MIGRATION_DATABASE_URL PGHOST PGPORT PGSERVICE PGPASSWORD; do [ -n "${!v:-}" ] && { echo "refusing: $v is set"; exit 2; }; done
D=$(mktemp -d); PORT=$((57000 + RANDOM % 1000)); APP=$(openssl rand -hex 24); TOK=$(openssl rand -hex 16)
cleanup(){ "$B/pg_ctl" -D "$D/pg" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$B/initdb" -D "$D/pg" -U supabase_admin -A trust >/dev/null
printf "host all all 127.0.0.1/32 scram-sha-256\n" >> "$D/pg/pg_hba.conf"
"$B/pg_ctl" -D "$D/pg" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c cluster_name=vbx-bazaar-verify" -l "$D/log" start >/dev/null
E=(env PATH="$B:$PATH" PGHOST="$D" PGPORT=$PORT VB_DISPOSABLE_TOKEN=$TOK)
echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" 0014 | grep -E '^applied 0014'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue ${VBX_STOP_AT:-} | grep -E '^applied 00(1[5-9]|2[0-9])'
"${E[@]}" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "ALTER ROLE vb_app PASSWORD '$APP'"
(cd "$ROOT/apps/api" && NODE_ENV=test VBX_EV_PORT=$PORT VBX_EV_SOCKET=$D VBX_EV_APP_PASSWORD=$APP bun --no-env-file test/bazaar-days-api.integration.ts)
