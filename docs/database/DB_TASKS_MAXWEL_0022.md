# Database task for Maxwel: migration 0022 (shipping with Shippo)

**Status:** ready to apply. Written and rehearsed on 2026-12-15; nothing is applied yet. Applied migrations today: 0001–0021.

## What it is

Migration 0022 prepares the database for Shippo shipping (`docs/SHIPPO_INTEGRATION_PLAN.md`):
- seller addresses;
- parcel sizes;
- live rates at checkout;
- labels;
- tracking;
- the webhook inbox.

No API route uses these tables yet. The API keeps working the same before and after 0022, so it can be applied any time, independently of releases.

- **File:** `apps/api/db/migrations/0022_shipping_shippo.sql`, sha256 `fd3be65b81694aea6552f7f84bfa644b21ef949d05ec72b3cc90e9c83488bd16` (also in `manifest.json`).

## What it changes

**New tables in `voxbazaar`:**

| Table | Purpose | vb_app privileges |
| --- | --- | --- |
| `shop_addresses` | The seller's ship-from and return address (private, one of each per shop). A home return address needs `home_ack_at`. | SELECT, DELETE; INSERT and UPDATE on the address columns (not `shop_id`, `kind`) |
| `shop_parcel_presets` | Package sizes, integers only (tenths of an inch, ounces) | SELECT, DELETE; INSERT; UPDATE on name and sizes |
| `shipping_rate_quotes` | Rates shown at checkout; USD only; single use | SELECT; INSERT (not `consumed_by_vendor_order_id`) |
| `shipments` | One row per purchased label; status checked by trigger | SELECT; UPDATE (`last_tracking_check_at`) only |
| `shipment_status_history` | Written only by a trigger | SELECT |
| `shippo_webhook_events` | Webhook inbox (dedupe key, no payload) | SELECT; INSERT (id, dedupe_key, event_type, object_id, authenticated_by); UPDATE (status, attempts, processed_at, outcome) |

**New columns on `voxbazaar.vendor_orders`:**
- `shipping_method` (`'flat'` or `'live'`, default `'flat'`);
- `shipping_rate_quote_id` (nullable FK);
- `label_cost_cents` (default 0, CHECK `0 <= label_cost_cents <= payout_cents`).

Existing rows get the defaults. **No existing constraint is dropped:** the 0003 and 0007 payout checks stay as they are. The seller transfer becomes `payout_cents - label_cost_cents`.

**Triggers:**
- `vendor_orders_guard_shipping` (BEFORE INSERT): a new vendor order starts with label cost 0. A live-rate order must use an unexpired, unused quote of its own shop with the same amount.
- `vendor_orders_consume_quote` (AFTER INSERT): marks that quote used.
- `shipments_check_transition`: allowed status changes; order, shop, cost and label are immutable.
- `shipments_record_status`: writes the history.

**Functions (SECURITY DEFINER, pinned search_path, EXECUTE granted to vb_app only):**
- `record_label_purchase(...)`: records a label and its cost under the vendor-order lock. Refused if:
  - the order is not the shop's, or not paid and awaiting shipment;
  - a seller transfer exists;
  - the cost exceeds the payout.
- `request_label_void(shipment, shop, actor)`;
- `settle_label_void(shipment, refunded, source)`;
- `apply_tracking_status(shipment, status, carrier_status, source)`: tracking can move the vendor order to shipped, then delivered.

No grants go to PUBLIC, anon or authenticated, and row level security stays off (like 0018 and 0021).

## Rehearsal (done)

- `docs/database/audit/tools/verify-shipping.sh` on a disposable Postgres cluster:
  - 54/54 integration checks (`apps/api/test/shipping.integration.ts`);
  - 7/7 reverse checks.
- Existing checks still pass with 0022 applied:
  - `verify-payout-money.sh` 12/12;
  - `verify-live.sh` 25/25, plus 5/5 for its reverse stopped at 0021.
- It was run on PostgreSQL 16. Please also run `verify-shipping.sh` on your PG 17.11 setup (default `PGBIN=$HOME/pg17.11/bin`) before applying.

## How to apply (same wrapper as 0019–0021)

1. Check the starting point: `SELECT max(id) FROM voxbazaar.schema_migrations;` must return **0021**. Otherwise stop and tell us.
2. Apply in one transaction:

   ```sql
   BEGIN;
   GRANT vb_owner TO postgres WITH INHERIT FALSE, SET TRUE;
   SET LOCAL ROLE vb_owner;
   -- the full contents of 0022_shipping_shippo.sql, unchanged
   INSERT INTO voxbazaar.schema_migrations (id, name, sha256)
     VALUES ('0022', '0022_shipping_shippo.sql', 'fd3be65b81694aea6552f7f84bfa644b21ef949d05ec72b3cc90e9c83488bd16');
   RESET ROLE;
   REVOKE vb_owner FROM postgres;
   COMMIT;
   ```

3. Verify (each query should return what its comment says):

   ```sql
   -- 0022 with the sha256 above
   SELECT id, sha256 FROM voxbazaar.schema_migrations ORDER BY id DESC LIMIT 1;
   -- 6 rows
   SELECT table_name FROM information_schema.tables WHERE table_schema = 'voxbazaar' AND table_name IN
     ('shop_addresses', 'shop_parcel_presets', 'shipping_rate_quotes', 'shipments', 'shipment_status_history', 'shippo_webhook_events');
   -- 3 rows: label_cost_cents 0, shipping_method 'flat'::text, shipping_rate_quote_id null
   SELECT column_name, column_default FROM information_schema.columns
    WHERE table_schema = 'voxbazaar' AND table_name = 'vendor_orders' AND column_name IN ('shipping_method', 'shipping_rate_quote_id', 'label_cost_cents');
   -- 0: no existing vendor order has a label cost
   SELECT count(*) FROM voxbazaar.vendor_orders WHERE label_cost_cents <> 0 OR shipping_method <> 'flat';
   -- 2 rows: the 0003 and 0007 payout checks are still there
   SELECT conname FROM pg_constraint WHERE conname IN ('vendor_order_totals_valid', 'vendor_orders_payout_matches');
   -- t, t, t, t, f
   SELECT has_function_privilege('vb_app', 'voxbazaar.record_label_purchase(text, text, text, text, text, text, text, text, text, text, text, integer, jsonb)', 'EXECUTE'),
          has_function_privilege('vb_app', 'voxbazaar.request_label_void(text, text, text)', 'EXECUTE'),
          has_function_privilege('vb_app', 'voxbazaar.settle_label_void(text, boolean, text)', 'EXECUTE'),
          has_function_privilege('vb_app', 'voxbazaar.apply_tracking_status(text, text, text, text)', 'EXECUTE'),
          has_table_privilege('vb_app', 'voxbazaar.shipments', 'INSERT');
   -- t, f: vb_app writes addresses but cannot move one to another shop
   SELECT has_column_privilege('vb_app', 'voxbazaar.shop_addresses', 'line1', 'UPDATE'),
          has_column_privilege('vb_app', 'voxbazaar.shop_addresses', 'shop_id', 'UPDATE');
   -- 0: nothing granted to anon, authenticated or PUBLIC on the new tables
   SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema = 'voxbazaar'
      AND grantee IN ('PUBLIC', 'anon', 'authenticated') AND table_name IN
      ('shop_addresses', 'shop_parcel_presets', 'shipping_rate_quotes', 'shipments', 'shipment_status_history', 'shippo_webhook_events');
   -- no rows: postgres can no longer act as vb_owner
   SELECT m.grantor::regrole, m.admin_option, m.inherit_option, m.set_option
     FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
    WHERE r.rolname = 'vb_owner' AND u.rolname = 'postgres' AND (m.set_option OR m.inherit_option);
   ```

   `role_table_grants` can show fewer rows on hosted for the same reason as `column_privileges`; if in doubt, check with `has_table_privilege('anon', …)`.
4. Send us the date. We then update `docs/SESSION_HANDOFF.md`: "Applied migrations: 0001–0022".

## If something goes wrong

- The whole step is one transaction, so a failure applies nothing. Send the error message; don't retry with changes.
- Reverse script: `docs/database/rollback/0022_shipping_shippo.down.sql.draft.txt`. It refuses unless 0022 is the latest migration and no vendor order uses a live rate or carries a label cost.
