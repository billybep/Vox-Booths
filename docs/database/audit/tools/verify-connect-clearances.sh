#!/usr/bin/env bash
# Clearing a refused Connect setup (migration 0026; apps/api/src/lib/connect-store.ts, connect-reviews.ts) against a
# DISPOSABLE PostgreSQL cluster, connected as vb_app like the API: first with 0001-0025 (clearing is unavailable and the
# API keeps working), then with 0026. Own cluster "vbx-connect-clear-verify", own socket directory, 127.0.0.1 only on a
# random high port, deleted at the end; no hosted credentials are read.
# PGBIN selects the server binaries (default $HOME/pg17.11/bin).
#   bash docs/database/audit/tools/verify-connect-clearances.sh        (from the repository root)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; B=${PGBIN:-$HOME/pg17.11/bin}
for v in DATABASE_URL MIGRATION_DATABASE_URL PGHOST PGPORT PGSERVICE PGPASSWORD; do [ -n "${!v:-}" ] && { echo "refusing: $v is set"; exit 2; }; done
D=$(mktemp -d); PORT=$((63000 + RANDOM % 1000)); APP=$(openssl rand -hex 24); TOK=$(openssl rand -hex 16)
cleanup(){ "$B/pg_ctl" -D "$D/pg" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$B/initdb" -D "$D/pg" -U supabase_admin -A trust >/dev/null
printf "host all all 127.0.0.1/32 scram-sha-256\n" >> "$D/pg/pg_hba.conf"
"$B/pg_ctl" -D "$D/pg" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c cluster_name=vbx-connect-clear-verify" -l "$D/log" start >/dev/null
E=(env PATH="$B:$PATH" PGHOST="$D" PGPORT=$PORT VB_DISPOSABLE_TOKEN=$TOK)
echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" 0014 | grep -E '^applied 0014'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue 0025 | grep -E '^applied 0025'
"${E[@]}" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "ALTER ROLE vb_app PASSWORD '$APP'"
RUN(){ (cd "$ROOT/apps/api" && NODE_ENV=test VBX_PHASE=$1 VBX_EV_PORT=$PORT VBX_EV_SOCKET=$D VBX_EV_APP_PASSWORD=$APP bun --no-env-file test/connect-clearances.integration.ts); }
RUN before
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue 0026 | grep -E '^applied 0026'
RUN after

# Reverse draft: refuses while clearance records exist; once they are gone it removes the function and table and puts
# back the 0012 trigger function; then 0026 applies again.
Q(){ "${E[@]}" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
pass=0; fail=0
ok(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1: got '$2', want '$3'"; fi; }
FN="SELECT count(*) FROM pg_proc WHERE oid = to_regprocedure('voxbazaar.rearm_connect_operation(text,text,text,text,text,jsonb,text,text,text)')"
TRG="SELECT position('connect_operation_clearances' in prosrc) > 0 FROM pg_proc WHERE oid = 'voxbazaar.protect_connect_operation()'::regprocedure"
ok '0026 adds the clear function' "$(Q -c "$FN")" '1'
ok 'the trigger knows clearances' "$(Q -c "$TRG")" 't'
DOWN="BEGIN; SET LOCAL ROLE vb_owner; $(cat "$ROOT/docs/database/rollback/0026_connect_operation_clearances.down.sql.draft.txt") COMMIT;"
ok 'reverse refuses while clearance records exist' "$(Q -c "$DOWN" 2>&1 | grep -c 'clearance records exist')" '1'
Q -c "DELETE FROM voxbazaar.connect_operation_clearances" >/dev/null
Q -c "$DOWN" >/dev/null
ok 'reverse removes the function' "$(Q -c "$FN")" '0'
ok 'reverse removes the table' "$(Q -c "SELECT to_regclass('voxbazaar.connect_operation_clearances') IS NULL")" 't'
ok 'reverse puts back the 0012 trigger function' "$(Q -c "$TRG")" 'f'
ok 'reverse removes the 0026 record' "$(Q -c "SELECT count(*) FROM voxbazaar.schema_migrations WHERE id = '0026'")" '0'
ok 'journal rows are kept by the reverse' "$(Q -c "SELECT count(*) FROM voxbazaar.connect_account_operations")" '5'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue 0026 | grep -E '^applied 0026' >/dev/null
ok '0026 applies again after the reverse' "$(Q -c "$FN")" '1'
echo "connect clearances reverse: $pass passed, $fail failed"; [ "$fail" -eq 0 ]
