#!/usr/bin/env bash
# Bazaar Day description and cancel reason (migration 0020) against a DISPOSABLE PostgreSQL cluster, connected as vb_app
# where the API would be. Same disposable-cluster rules as verify-review-photos.sh: own cluster
# "vbx-bazaar-details-verify", own socket directory, 127.0.0.1 only on a random high port, deleted at the end; no hosted
# credentials are read. PGBIN selects the server binaries (default $HOME/pg17.11/bin).
#   bash docs/database/audit/tools/verify-bazaar-day-details.sh        (from the repository root)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; B=${PGBIN:-$HOME/pg17.11/bin}
for v in DATABASE_URL MIGRATION_DATABASE_URL PGHOST PGPORT PGSERVICE PGPASSWORD; do [ -n "${!v:-}" ] && { echo "refusing: $v is set"; exit 2; }; done
D=$(mktemp -d); PORT=$((59000 + RANDOM % 1000)); TOK=$(openssl rand -hex 16)
cleanup(){ "$B/pg_ctl" -D "$D/pg" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$B/initdb" -D "$D/pg" -U supabase_admin -A trust >/dev/null
"$B/pg_ctl" -D "$D/pg" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c cluster_name=vbx-bazaar-details-verify" -l "$D/log" start >/dev/null
E=(env PATH="$B:$PATH" PGHOST="$D" PGPORT=$PORT VB_DISPOSABLE_TOKEN=$TOK)
echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" 0019 | grep -E '^applied 0019'
Q(){ "${E[@]}" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
STAFF=$(Q -c "SELECT id FROM voxbazaar.users WHERE staff_role = 'super_admin' AND status = 'active' ORDER BY id LIMIT 1")
[ -n "$STAFF" ] || { echo "no active Super Admin in the replica"; exit 1; }
# As vb_app with the staff actor, like the API (routes/bazaar-days.ts); one transaction per call.
A(){ Q <<SQL | grep -v '^$' | tail -n +2
BEGIN; SET LOCAL ROLE vb_app; SELECT set_config('vbx.actor', '$STAFF', true) || set_config('vbx.actor_type', 'staff', true);
$1; COMMIT;
SQL
}
# Two Bazaar Days written before 0020: one stays published, one is cancelled.
A "INSERT INTO voxbazaar.bazaar_events (id, slug, name, theme, starts_at, ends_at, time_zone, capacity, claim_closes_at) VALUES
  ('bzd_old_day', 'old-day', 'Old Day', '', now() + interval '10 days', now() + interval '10 days 6 hours', 'America/New_York', 10, now() + interval '9 days'),
  ('bzd_old_cancelled', 'old-cancelled', 'Old Cancelled', '', now() + interval '11 days', now() + interval '11 days 6 hours', 'America/New_York', 10, now() + interval '10 days')"
A "UPDATE voxbazaar.bazaar_events SET status = 'cancelled' WHERE id = 'bzd_old_cancelled'"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue | grep -E '^applied 0020'
pass=0; fail=0
ok(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1: got '$2', want '$3'"; fi; }
refused(){ local e; if e=$(A "$2" 2>&1); then fail=$((fail+1)); echo "FAIL $1: accepted"; elif grep -q "$3" <<<"$e"; then pass=$((pass+1)); echo "ok   $1 (refused: $3)"; else fail=$((fail+1)); echo "FAIL $1: $e"; fi; }
ok 'existing days get an empty description and no cancel reason' "$(Q -c "SELECT string_agg(id || '=' || description || '/' || coalesce(cancel_reason, 'null'), ',' ORDER BY id) FROM voxbazaar.bazaar_events WHERE id IN ('bzd_old_day', 'bzd_old_cancelled')")" 'bzd_old_cancelled=/null,bzd_old_day=/null'
ok 'vb_app inserts a day with a description' "$(A "INSERT INTO voxbazaar.bazaar_events (id, slug, name, theme, starts_at, ends_at, time_zone, capacity, claim_closes_at, description) VALUES ('bzd_new_day', 'new-day', 'New Day', '', now() + interval '12 days', now() + interval '12 days 6 hours', 'America/New_York', 10, now() + interval '11 days', 'Demos all day') RETURNING description")" 'Demos all day'
ok 'vb_app edits the description' "$(A "UPDATE voxbazaar.bazaar_events SET description = repeat('d', 1000) WHERE id = 'bzd_new_day' RETURNING char_length(description)")" '1000'
refused 'a description over 1000 characters' "UPDATE voxbazaar.bazaar_events SET description = repeat('d', 1001) WHERE id = 'bzd_new_day'" 'bazaar_events_description_len'
refused 'a NULL description' "UPDATE voxbazaar.bazaar_events SET description = NULL WHERE id = 'bzd_new_day'" 'not-null'
refused 'a cancel reason on a day that is not cancelled' "UPDATE voxbazaar.bazaar_events SET cancel_reason = 'x' WHERE id = 'bzd_old_day'" 'bazaar_events_cancel_reason_valid'
refused 'a blank cancel reason' "UPDATE voxbazaar.bazaar_events SET status = 'cancelled', cancel_reason = '  ' WHERE id = 'bzd_old_day'" 'bazaar_events_cancel_reason_valid'
refused 'a cancel reason over 500 characters' "UPDATE voxbazaar.bazaar_events SET status = 'cancelled', cancel_reason = repeat('r', 501) WHERE id = 'bzd_old_day'" 'bazaar_events_cancel_reason_valid'
ok 'vb_app cancels with a reason in one update' "$(A "UPDATE voxbazaar.bazaar_events SET status = 'cancelled', cancel_reason = 'Venue closed' WHERE id = 'bzd_old_day' RETURNING status || ':' || cancel_reason")" 'cancelled:Venue closed'
ok 'the status history records the cancel' "$(Q -c "SELECT to_status || ':' || actor_type FROM voxbazaar.bazaar_event_status_history WHERE event_id = 'bzd_old_day' ORDER BY recorded_at DESC LIMIT 1")" 'cancelled:staff'
refused 'a reason cannot be added to a day cancelled earlier (0015 guard)' "UPDATE voxbazaar.bazaar_events SET cancel_reason = 'Late' WHERE id = 'bzd_old_cancelled'" 'VBX_EVENT_NOT_EDITABLE'
refused 'a cancelled day keeps its reason' "UPDATE voxbazaar.bazaar_events SET cancel_reason = NULL WHERE id = 'bzd_old_day'" 'VBX_EVENT_NOT_EDITABLE'
A "SELECT set_config('vbx.actor_type', 'seller', true); UPDATE voxbazaar.bazaar_events SET description = 'x' WHERE id = 'bzd_new_day'" >/dev/null 2>&1 || true
ok 'a seller cannot write a description (staff only: RLS or guard)' "$(Q -c "SELECT char_length(description) FROM voxbazaar.bazaar_events WHERE id = 'bzd_new_day'")" '1000'
ok 'grants on the new columns: vb_app only' "$(Q -c "SELECT string_agg(DISTINCT grantee || ':' || column_name || ':' || privilege_type, ',' ORDER BY grantee || ':' || column_name || ':' || privilege_type) FROM information_schema.column_privileges WHERE table_schema = 'voxbazaar' AND table_name = 'bazaar_events' AND column_name IN ('description', 'cancel_reason') AND grantee NOT IN ('vb_owner', 'supabase_admin')")" 'vb_app:cancel_reason:SELECT,vb_app:cancel_reason:UPDATE,vb_app:description:INSERT,vb_app:description:SELECT,vb_app:description:UPDATE'
ok 'schema_migrations records 0020' "$(Q -c "SELECT count(*) FROM voxbazaar.schema_migrations WHERE id = '0020'")" '1'
# Reverse draft: refused while a description or reason exists; after clearing the test rows it removes the columns, and 0020 applies again.
refused_owner(){ local e; if e=$(Q -c "$2" 2>&1); then fail=$((fail+1)); echo "FAIL $1: accepted"; elif grep -q "$3" <<<"$e"; then pass=$((pass+1)); echo "ok   $1 (refused: $3)"; else fail=$((fail+1)); echo "FAIL $1: $e"; fi; }
DOWN="BEGIN; SET LOCAL ROLE vb_owner; $(cat "$ROOT/docs/database/rollback/0020_bazaar_day_details.down.sql.draft.txt") COMMIT;"
refused_owner 'reverse refused while details exist' "$DOWN" 'VBX_ROLLBACK_REFUSED'
Q -c "DELETE FROM voxbazaar.bazaar_event_status_history WHERE event_id IN ('bzd_old_day', 'bzd_new_day'); DELETE FROM voxbazaar.bazaar_events WHERE id IN ('bzd_old_day', 'bzd_new_day')" >/dev/null
Q -c "$DOWN" >/dev/null
ok 'reverse removes both columns' "$(Q -c "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'voxbazaar' AND table_name = 'bazaar_events' AND column_name IN ('description', 'cancel_reason')")" '0'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue | grep -E '^applied 0020' >/dev/null
ok '0020 applies again after the reverse' "$(Q -c "SELECT description || '/' || coalesce(cancel_reason, 'null') FROM voxbazaar.bazaar_events WHERE id = 'bzd_old_cancelled'")" '/null'
echo "bazaar day details: $pass passed, $fail failed"; [ "$fail" -eq 0 ]
