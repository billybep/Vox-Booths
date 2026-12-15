#!/usr/bin/env bash
# Review photos (migration 0019) against a DISPOSABLE PostgreSQL cluster, connected as vb_app where the API would be.
# Same disposable-cluster rules as verify-follows.sh: own cluster "vbx-review-photos-verify", own socket directory,
# 127.0.0.1 only on a random high port, deleted at the end; no hosted credentials are read.
# PGBIN selects the server binaries (default $HOME/pg17.11/bin).
#   bash docs/database/audit/tools/verify-review-photos.sh        (from the repository root)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; B=${PGBIN:-$HOME/pg17.11/bin}
for v in DATABASE_URL MIGRATION_DATABASE_URL PGHOST PGPORT PGSERVICE PGPASSWORD; do [ -n "${!v:-}" ] && { echo "refusing: $v is set"; exit 2; }; done
D=$(mktemp -d); PORT=$((58000 + RANDOM % 1000)); TOK=$(openssl rand -hex 16)
cleanup(){ "$B/pg_ctl" -D "$D/pg" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$B/initdb" -D "$D/pg" -U supabase_admin -A trust >/dev/null
"$B/pg_ctl" -D "$D/pg" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c cluster_name=vbx-review-photos-verify" -l "$D/log" start >/dev/null
E=(env PATH="$B:$PATH" PGHOST="$D" PGPORT=$PORT VB_DISPOSABLE_TOKEN=$TOK)
echo "commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" 0018 | grep -E '^applied 0018'
# One review row written before 0019, as the cluster superuser like the other verify scripts (the fixture needs a delivered vendor order).
Q(){ "${E[@]}" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
Q <<'SQL'
INSERT INTO voxbazaar.users (id, email, password_hash, full_name) VALUES
  ('usr_rp', 'rp@example.test', '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo', 'Rev Buyer'),
  ('usr_rs', 'rs@example.test', '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo', 'Rev Seller');
INSERT INTO voxbazaar.shops (id, owner_id, slug, name, city, state, status) VALUES ('shp_rp', 'usr_rs', 'rp-shop', 'RP Shop', 'Austin', 'TX', 'approved');
INSERT INTO voxbazaar.categories (slug, name) VALUES ('rp-ceramics', 'RP Ceramics') ON CONFLICT DO NOTHING;
INSERT INTO voxbazaar.products (id, shop_id, slug, title, category, price_cents) VALUES
  ('prd_rp1', 'shp_rp', 'rp-1', 'Mug', 'rp-ceramics', 1000), ('prd_rp2', 'shp_rp', 'rp-2', 'Bowl', 'rp-ceramics', 1000), ('prd_rp3', 'shp_rp', 'rp-3', 'Plate', 'rp-ceramics', 1000);
BEGIN;  -- order totals are checked against the vendor orders at commit
INSERT INTO voxbazaar.orders (id, buyer_id, email, access_key, contact, items_cents, shipping_cents, tax_cents, total_cents, payment) VALUES
  ('ord_rp', 'usr_rp', 'rp@example.test', 'key_rp', '{}', 1000, 0, 0, 1000, '{"status":"paid","provider":"none"}');
INSERT INTO voxbazaar.vendor_orders (id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status) VALUES
  ('vo_rp', 'ord_rp', 'shp_rp', '[{"productId":"prd_rp1","title":"Mug","quantity":1,"unitCents":1000,"lineCents":1000}]', 'ship', '[1,3]', 1000, 0, 0, 50, 950, 'delivered');
COMMIT;
INSERT INTO voxbazaar.reviews (id, product_id, shop_id, vendor_order_id, user_id, author_name, rating) VALUES ('rev_old', 'prd_rp1', 'shp_rp', 'vo_rp', 'usr_rp', 'Rev B.', 5);
SQL
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue | grep -E '^applied 0019'
pass=0; fail=0
ok(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1: got '$2', want '$3'"; fi; }
refused(){ local e; if e=$(Q -c "SET ROLE vb_app; $2" 2>&1); then fail=$((fail+1)); echo "FAIL $1: accepted"; elif grep -q "$3" <<<"$e"; then pass=$((pass+1)); echo "ok   $1 (refused: $3)"; else fail=$((fail+1)); echo "FAIL $1: $e"; fi; }
ok 'existing review gets []' "$(Q -c "SELECT photos::text FROM voxbazaar.reviews WHERE id = 'rev_old'")" '[]'
ok 'vb_app inserts a review with 3 photos' "$(Q -c "SET ROLE vb_app; INSERT INTO voxbazaar.reviews (id, product_id, shop_id, vendor_order_id, author_name, rating, photos) VALUES ('rev_3', 'prd_rp2', 'shp_rp', 'vo_rp', 'Rev B.', 4, '[\"https://x.test/uploads/reviews_vo_rp_a.jpg\",\"b\",\"c\"]') RETURNING jsonb_array_length(photos)")" '3'
refused 'four photos' "INSERT INTO voxbazaar.reviews (id, product_id, shop_id, vendor_order_id, author_name, rating, photos) VALUES ('rev_4', 'prd_rp3', 'shp_rp', 'vo_rp', 'R', 4, '[\"a\",\"b\",\"c\",\"d\"]')" 'reviews_photos_shape'
refused 'a non-string photo' "INSERT INTO voxbazaar.reviews (id, product_id, shop_id, vendor_order_id, author_name, rating, photos) VALUES ('rev_5', 'prd_rp3', 'shp_rp', 'vo_rp', 'R', 4, '[\"a\", 1]')" 'reviews_photos_shape'
refused 'an object instead of a list' "INSERT INTO voxbazaar.reviews (id, product_id, shop_id, vendor_order_id, author_name, rating, photos) VALUES ('rev_6', 'prd_rp3', 'shp_rp', 'vo_rp', 'R', 4, '{\"a\":1}')" 'reviews_photos_shape'
refused 'an oversized value' "INSERT INTO voxbazaar.reviews (id, product_id, shop_id, vendor_order_id, author_name, rating, photos) VALUES ('rev_7', 'prd_rp3', 'shp_rp', 'vo_rp', 'R', 4, jsonb_build_array(repeat('x', 9000)))" 'reviews_photos_shape'
refused 'vb_app cannot change photos later' "UPDATE voxbazaar.reviews SET photos = '[]' WHERE id = 'rev_3'" 'permission denied'
ok 'vb_app can still reply and moderate' "$(Q -c "SET ROLE vb_app; UPDATE voxbazaar.reviews SET reply = 'Thanks', status = 'removed' WHERE id = 'rev_3' RETURNING status")" 'removed'
ok 'no grant on photos for PUBLIC, anon or authenticated' "$(Q -c "SELECT count(*) FROM information_schema.column_privileges WHERE table_schema = 'voxbazaar' AND table_name = 'reviews' AND column_name = 'photos' AND grantee NOT IN ('vb_owner', 'vb_app', 'supabase_admin')")" '0'
ok 'schema_migrations records 0019' "$(Q -c "SELECT count(*) FROM voxbazaar.schema_migrations WHERE id = '0019'")" '1'
# Reverse draft: refused while a review has photos; after deleting the test row it removes the column, and 0019 applies again.
refused_owner(){ local e; if e=$(Q -c "$2" 2>&1); then fail=$((fail+1)); echo "FAIL $1: accepted"; elif grep -q "$3" <<<"$e"; then pass=$((pass+1)); echo "ok   $1 (refused: $3)"; else fail=$((fail+1)); echo "FAIL $1: $e"; fi; }
DOWN="BEGIN; SET LOCAL ROLE vb_owner; $(cat "$ROOT/docs/database/rollback/0019_review_photos.down.sql.draft.txt") COMMIT;"
refused_owner 'reverse refused while photos exist' "$DOWN" 'VBX_ROLLBACK_REFUSED'
Q -c "DELETE FROM voxbazaar.reviews WHERE id = 'rev_3'" >/dev/null
Q -c "$DOWN" >/dev/null
ok 'reverse removes the column' "$(Q -c "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'voxbazaar' AND table_name = 'reviews' AND column_name = 'photos'")" '0'
"${E[@]}" bash "$ROOT/docs/database/audit/tools/build-local-replica.sh" --continue | grep -E '^applied 0019' >/dev/null
ok '0019 applies again after the reverse' "$(Q -c "SELECT photos::text FROM voxbazaar.reviews WHERE id = 'rev_old'")" '[]'
echo "review photos: $pass passed, $fail failed"; [ "$fail" -eq 0 ]
