#!/usr/bin/env bash
# Shipping with Shippo (migration 0022: tables, checks, privileges and the label money functions) against a DISPOSABLE PostgreSQL
# cluster with every migration applied, connected as vb_app like the API. Own cluster "vbx-shipping-verify", own socket
# directory, 127.0.0.1 only on a random high port, deleted at the end; no hosted credentials are read.
# PGBIN selects the server binaries (default $HOME/pg17.11/bin). Once later migrations exist, run it with VBX_STOP_AT=0022:
# the reverse check needs 0022 to be the latest applied migration.
#   bash docs/database/audit/tools/verify-shipping.sh        (from the repository root)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; B=${PGBIN:-$HOME/pg17.11/bin}
for v in DATABASE_URL MIGRATION_DATABASE_URL PGHOST PGPORT PGSERVICE PGPASSWORD; do [ -n "${!v:-}" ] && { echo "refusing: $v is set"; exit 2; }; done
D=$(mktemp -d); PORT=$((61000 + RANDOM % 1000)); APP=$(openssl rand -hex 24); TOK=$(openssl rand -hex 16)
cleanup(){ "$B/pg_ctl" -D "$D/pg" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$B/initdb" -D "$D/pg" -U supabase_admin -A trust >/dev/null
printf "host all all 127.0.0.1/32 scram-sha-256\n" >> "$D/pg/pg_hba.conf"
"$B/pg_ctl" -D "$D/pg" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c cluster_name=vbx-shipping-verify" -l "$D/log" start >/dev/null
E=(env PATH="$B:$PATH" PGHOST="$D" PGPORT=$PORT VB_DISPOSABLE_TOKEN=$TOK)
echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" 0014 | grep -E '^applied 0014'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue ${VBX_STOP_AT:-} | grep -E '^applied 00(1[5-9]|2[0-9])'
"${E[@]}" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "ALTER ROLE vb_app PASSWORD '$APP'"
(cd "$ROOT/apps/api" && NODE_ENV=test VBX_EV_PORT=$PORT VBX_EV_SOCKET=$D VBX_EV_APP_PASSWORD=$APP bun --no-env-file test/shipping.integration.ts)

# Reverse draft: refused while a vendor order carries a label cost; then it removes everything 0022 added, and 0022
# applies again.
Q(){ "${E[@]}" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
pass=0; fail=0
ok(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1: got '$2', want '$3'"; fi; }
DOWN="BEGIN; SET LOCAL ROLE vb_owner; $(cat "$ROOT/docs/database/rollback/0022_shipping_shippo.down.sql.draft.txt") COMMIT;"
if e=$(Q -c "$DOWN" 2>&1); then fail=$((fail+1)); echo "FAIL reverse accepted with label costs"; elif grep -q VBX_ROLLBACK_REFUSED <<<"$e"; then pass=$((pass+1)); echo "ok   reverse refused while vendor orders carry label costs"; else fail=$((fail+1)); echo "FAIL $e"; fi
# The integration data is test data: clear it so the reverse can run.
Q -c "TRUNCATE voxbazaar.shippo_webhook_events, voxbazaar.shipment_status_history, voxbazaar.shipments, voxbazaar.seller_transfer_operations, voxbazaar.order_status_history, voxbazaar.vendor_orders, voxbazaar.orders, voxbazaar.shipping_rate_quotes CASCADE" >/dev/null
Q -c "$DOWN" >/dev/null
T="'shop_addresses', 'shop_parcel_presets', 'shipping_rate_quotes', 'shipments', 'shipment_status_history', 'shippo_webhook_events'"
ok 'reverse drops the six tables' "$(Q -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'voxbazaar' AND table_name IN ($T)")" '0'
ok 'reverse drops the vendor_orders columns' "$(Q -c "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'voxbazaar' AND table_name = 'vendor_orders' AND column_name IN ('shipping_method', 'shipping_rate_quote_id', 'label_cost_cents')")" '0'
ok 'reverse drops the functions' "$(Q -c "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'voxbazaar' AND p.proname IN ('record_label_purchase', 'request_label_void', 'settle_label_void', 'apply_tracking_status', 'vendor_orders_guard_shipping', 'vendor_orders_consume_quote', 'shipments_check_transition', 'shipments_record_status')")" '0'
ok 'the 0003 and 0007 payout checks are untouched' "$(Q -c "SELECT count(*) FROM pg_constraint WHERE conname IN ('vendor_order_totals_valid', 'vendor_orders_payout_matches')")" '2'
ok 'reverse removes the 0022 record' "$(Q -c "SELECT count(*) FROM voxbazaar.schema_migrations WHERE id = '0022'")" '0'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue | grep -E '^applied 0022' >/dev/null
ok '0022 applies again after the reverse' "$(Q -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'voxbazaar' AND table_name IN ($T)")" '6'
echo "shipping reverse: $pass passed, $fail failed"; [ "$fail" -eq 0 ]
