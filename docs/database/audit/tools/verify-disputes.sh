#!/usr/bin/env bash
# Seller disputes (migration 0024; apps/api/src/lib/disputes.ts, routes/disputes.ts) against a DISPOSABLE PostgreSQL
# cluster with every migration applied, connected as vb_app like the API. Own cluster "vbx-disputes-verify", own socket
# directory, 127.0.0.1 only on a random high port, deleted at the end; no hosted credentials are read.
# PGBIN selects the server binaries (default $HOME/pg17.11/bin).
#   bash docs/database/audit/tools/verify-disputes.sh        (from the repository root)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; B=${PGBIN:-$HOME/pg17.11/bin}
for v in DATABASE_URL MIGRATION_DATABASE_URL PGHOST PGPORT PGSERVICE PGPASSWORD; do [ -n "${!v:-}" ] && { echo "refusing: $v is set"; exit 2; }; done
D=$(mktemp -d); PORT=$((61000 + RANDOM % 1000)); APP=$(openssl rand -hex 24); TOK=$(openssl rand -hex 16)
cleanup(){ "$B/pg_ctl" -D "$D/pg" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$B/initdb" -D "$D/pg" -U supabase_admin -A trust >/dev/null
printf "host all all 127.0.0.1/32 scram-sha-256\n" >> "$D/pg/pg_hba.conf"
"$B/pg_ctl" -D "$D/pg" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c cluster_name=vbx-disputes-verify" -l "$D/log" start >/dev/null
E=(env PATH="$B:$PATH" PGHOST="$D" PGPORT=$PORT VB_DISPOSABLE_TOKEN=$TOK)
echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" 0014 | grep -E '^applied 0014'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue ${VBX_STOP_AT:-} | grep -E '^applied 00(1[5-9]|2[0-9])'
"${E[@]}" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "ALTER ROLE vb_app PASSWORD '$APP'"
(cd "$ROOT/apps/api" && NODE_ENV=test VBX_EV_PORT=$PORT VBX_EV_SOCKET=$D VBX_EV_APP_PASSWORD=$APP bun --no-env-file test/disputes.integration.ts)

# Reverse draft: refused while a dispute is open or lost; then it drops both tables, and 0024 applies again.
Q(){ "${E[@]}" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
pass=0; fail=0
ok(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1: got '$2', want '$3'"; fi; }
DOWN="BEGIN; SET LOCAL ROLE vb_owner; $(cat "$ROOT/docs/database/rollback/0024_seller_disputes.down.sql.draft.txt") COMMIT;"
Q -c "INSERT INTO voxbazaar.seller_disputes (id, stripe_dispute_id, stripe_charge_id, order_id, vendor_order_id, shop_id, amount_cents, transferred_cents, recovery_cents) VALUES ('sdp_open', 'dp_OPEN', 'ch_dp1', 'ord_dp1', 'vo_dp1', 'shp_dp1', 1, 0, 0)" >/dev/null
if e=$(Q -c "$DOWN" 2>&1); then fail=$((fail+1)); echo "FAIL reverse accepted with an open dispute"; elif grep -q VBX_ROLLBACK_REFUSED <<<"$e"; then pass=$((pass+1)); echo "ok   reverse refused while a dispute is open"; else fail=$((fail+1)); echo "FAIL $e"; fi
Q -c "UPDATE voxbazaar.seller_disputes SET status = 'won' WHERE status = 'open'" >/dev/null
Q -c "UPDATE voxbazaar.seller_disputes SET status = 'written_off', resolved_at = now() WHERE status = 'lost'" >/dev/null
Q -c "$DOWN" >/dev/null
ok 'reverse drops both tables' "$(Q -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'voxbazaar' AND table_name IN ('seller_disputes', 'seller_dispute_history')")" '0'
ok 'reverse drops both functions' "$(Q -c "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'voxbazaar' AND p.proname IN ('seller_disputes_check', 'seller_disputes_record')")" '0'
ok 'reverse removes the 0024 record' "$(Q -c "SELECT count(*) FROM voxbazaar.schema_migrations WHERE id = '0024'")" '0'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue | grep -E '^applied 0024' >/dev/null
ok '0024 applies again after the reverse' "$(Q -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'voxbazaar' AND table_name IN ('seller_disputes', 'seller_dispute_history')")" '2'
ok 'grants after re-apply: vb_app as designed' "$(Q -c "SELECT string_agg(table_name || ':' || privilege_type, ',' ORDER BY table_name, privilege_type) FROM information_schema.table_privileges WHERE table_schema = 'voxbazaar' AND grantee = 'vb_app' AND table_name IN ('seller_disputes', 'seller_dispute_history')")" 'seller_dispute_history:SELECT,seller_disputes:SELECT'
echo "disputes reverse: $pass passed, $fail failed"; [ "$fail" -eq 0 ]
