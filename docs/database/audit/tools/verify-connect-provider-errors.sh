#!/usr/bin/env bash
# Stripe's error details on the Connect journal (migration 0025; apps/api/src/lib/connect-store.ts, connect-reviews.ts)
# against a DISPOSABLE PostgreSQL cluster, connected as vb_app like the API: first with 0001-0024 (the API must work
# without the columns), then with 0025. Own cluster "vbx-connect-errors-verify", own socket directory, 127.0.0.1 only on
# a random high port, deleted at the end; no hosted credentials are read.
# PGBIN selects the server binaries (default $HOME/pg17.11/bin).
#   bash docs/database/audit/tools/verify-connect-provider-errors.sh        (from the repository root)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; B=${PGBIN:-$HOME/pg17.11/bin}
for v in DATABASE_URL MIGRATION_DATABASE_URL PGHOST PGPORT PGSERVICE PGPASSWORD; do [ -n "${!v:-}" ] && { echo "refusing: $v is set"; exit 2; }; done
D=$(mktemp -d); PORT=$((62000 + RANDOM % 1000)); APP=$(openssl rand -hex 24); TOK=$(openssl rand -hex 16)
cleanup(){ "$B/pg_ctl" -D "$D/pg" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$B/initdb" -D "$D/pg" -U supabase_admin -A trust >/dev/null
printf "host all all 127.0.0.1/32 scram-sha-256\n" >> "$D/pg/pg_hba.conf"
"$B/pg_ctl" -D "$D/pg" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c cluster_name=vbx-connect-errors-verify" -l "$D/log" start >/dev/null
E=(env PATH="$B:$PATH" PGHOST="$D" PGPORT=$PORT VB_DISPOSABLE_TOKEN=$TOK)
echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" 0014 | grep -E '^applied 0014'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue 0024 | grep -E '^applied 0024'
"${E[@]}" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "ALTER ROLE vb_app PASSWORD '$APP'"
RUN(){ (cd "$ROOT/apps/api" && NODE_ENV=test VBX_PHASE=$1 VBX_EV_PORT=$PORT VBX_EV_SOCKET=$D VBX_EV_APP_PASSWORD=$APP bun --no-env-file test/connect-provider-errors.integration.ts); }
RUN before
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue 0025 | grep -E '^applied 0025'
RUN after

# Reverse draft: removes the five columns and the grant; then 0025 applies again.
Q(){ "${E[@]}" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
pass=0; fail=0
ok(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1: got '$2', want '$3'"; fi; }
COLS="SELECT count(*) FROM information_schema.columns WHERE table_schema = 'voxbazaar' AND table_name = 'connect_account_operations' AND column_name LIKE 'provider\_error\_%' OR (table_schema = 'voxbazaar' AND table_name = 'connect_account_operations' AND column_name = 'provider_request_id')"
ok '0025 adds five columns' "$(Q -c "$COLS")" '5'
ok 'only vb_app gets UPDATE on them' "$(Q -c "SELECT string_agg(DISTINCT grantee, ',') FROM information_schema.column_privileges WHERE table_schema = 'voxbazaar' AND table_name = 'connect_account_operations' AND privilege_type = 'UPDATE' AND (column_name LIKE 'provider\_error\_%' OR column_name = 'provider_request_id') AND grantee NOT IN ('vb_owner', 'supabase_admin')")" 'vb_app'
DOWN="BEGIN; SET LOCAL ROLE vb_owner; $(cat "$ROOT/docs/database/rollback/0025_connect_provider_errors.down.sql.draft.txt") COMMIT;"
Q -c "$DOWN" >/dev/null
ok 'reverse removes the columns' "$(Q -c "$COLS")" '0'
ok 'reverse removes the 0025 record' "$(Q -c "SELECT count(*) FROM voxbazaar.schema_migrations WHERE id = '0025'")" '0'
ok 'journal rows are kept by the reverse' "$(Q -c "SELECT count(*) FROM voxbazaar.connect_account_operations")" '2'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue 0025 | grep -E '^applied 0025' >/dev/null
ok '0025 applies again after the reverse' "$(Q -c "$COLS")" '5'
echo "connect provider errors reverse: $pass passed, $fail failed"; [ "$fail" -eq 0 ]
