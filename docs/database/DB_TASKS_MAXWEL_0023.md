# Database task for Maxwel: migration 0023 (seller subscriptions)

**Status:** ready to apply. Written and rehearsed on 2026-12-15; nothing is applied yet. Applied migrations today: 0001–0022.

## What it is

Migration 0023 stores each shop's seller plan: **Starter** (free) or **Premium Booth** ($19.99 a month, billed with
Stripe Billing on the platform account). The API keeps working the same before and after 0023: without it every shop
reads as Starter and the plan buttons answer 503. So it can be applied any time, independently of releases.

- **File:** `apps/api/db/migrations/0023_seller_subscriptions.sql`, sha256 `8596aa404ee8df31ed36352debb85bf6a356411d7f481877fdef7aa4afdba371` (also in `manifest.json`).

## What it changes

**New tables in `voxbazaar`** (no existing table changes):

| Table | Purpose | vb_app privileges |
| --- | --- | --- |
| `shop_subscriptions` | One row per shop that chose a plan: Starter choice time, Stripe customer and subscription ids, Stripe status, price in cents, period end | SELECT; INSERT (shop_id, plan, starter_chosen_at, stripe_customer_id, livemode); UPDATE on the plan and Stripe fields, **not** `shop_id`; no DELETE |
| `shop_subscription_history` | Every status or plan change, written only by a trigger | SELECT |

**Checks:** plan is `starter` or `premium`; status is one of Stripe's (`none`, `incomplete`, `incomplete_expired`,
`trialing`, `active`, `past_due`, `unpaid`, `canceled`, `paused`); `status = 'none'` exactly when there is no Stripe
subscription id; a subscription needs a customer; Stripe ids must look like `cus_…` / `sub_…`; price is not negative;
one customer and one subscription id per shop (UNIQUE).

**Triggers (functions with pinned search_path; EXECUTE revoked from PUBLIC):**
- `shop_subscriptions_check` (BEFORE INSERT/UPDATE): `shop_id` and a set customer id never change; a subscription that
  Stripe ended (`canceled`, `incomplete_expired`) cannot change status under the same id; `last_event_at` only moves
  forward (out-of-order webhooks); sets `updated_at`.
- `shop_subscriptions_record` (AFTER INSERT/UPDATE, SECURITY DEFINER): writes `shop_subscription_history`.

No grants go to PUBLIC, anon or authenticated, and row level security stays off (like 0018, 0021 and 0022).

## Rehearsal (done)

- `docs/database/audit/tools/verify-subscriptions.sh` on a disposable PostgreSQL 16 cluster:
  - 26/26 integration checks (`apps/api/test/subscriptions.integration.ts`, as `vb_app`);
  - 6/6 reverse checks.
- Existing checks still pass with 0023 in the repo: `verify-shipping.sh` 95/95 plus 7/7 reverse, run with
  `VBX_STOP_AT=0022` (its reverse needs 0022 to be the latest migration).
- Please also run `verify-subscriptions.sh` on your PG 17.11 setup (default `PGBIN=$HOME/pg17.11/bin`) before applying.

## How to apply (same wrapper as 0019–0022)

1. Check the starting point: `SELECT max(id) FROM voxbazaar.schema_migrations;` must return **0022**. Otherwise stop and tell us.
2. Apply in one transaction:

   ```sql
   BEGIN;
   GRANT vb_owner TO postgres WITH INHERIT FALSE, SET TRUE;
   SET LOCAL ROLE vb_owner;
   -- the full contents of 0023_seller_subscriptions.sql, unchanged
   INSERT INTO voxbazaar.schema_migrations (id, name, sha256)
     VALUES ('0023', '0023_seller_subscriptions.sql', '8596aa404ee8df31ed36352debb85bf6a356411d7f481877fdef7aa4afdba371');
   RESET ROLE;
   REVOKE vb_owner FROM postgres;
   COMMIT;
   ```

3. Verify (each query should return what its comment says):

   ```sql
   -- 0023 with the sha256 above
   SELECT id, sha256 FROM voxbazaar.schema_migrations ORDER BY id DESC LIMIT 1;
   -- 2 rows
   SELECT table_name FROM information_schema.tables WHERE table_schema = 'voxbazaar'
      AND table_name IN ('shop_subscriptions', 'shop_subscription_history');
   -- t, t, f, f, f: vb_app reads and updates the status, but cannot move a row, delete, or write history
   SELECT has_table_privilege('vb_app', 'voxbazaar.shop_subscriptions', 'SELECT'),
          has_column_privilege('vb_app', 'voxbazaar.shop_subscriptions', 'status', 'UPDATE'),
          has_column_privilege('vb_app', 'voxbazaar.shop_subscriptions', 'shop_id', 'UPDATE'),
          has_table_privilege('vb_app', 'voxbazaar.shop_subscriptions', 'DELETE'),
          has_table_privilege('vb_app', 'voxbazaar.shop_subscription_history', 'INSERT');
   -- f, f, f, f: nothing for anon or authenticated
   SELECT has_table_privilege('anon', 'voxbazaar.shop_subscriptions', 'SELECT'),
          has_table_privilege('authenticated', 'voxbazaar.shop_subscriptions', 'SELECT'),
          has_table_privilege('anon', 'voxbazaar.shop_subscription_history', 'SELECT'),
          has_table_privilege('authenticated', 'voxbazaar.shop_subscription_history', 'SELECT');
   -- 0 rows in both tables right after applying
   SELECT (SELECT count(*) FROM voxbazaar.shop_subscriptions), (SELECT count(*) FROM voxbazaar.shop_subscription_history);
   -- no rows: postgres can no longer act as vb_owner
   SELECT m.grantor::regrole, m.admin_option, m.inherit_option, m.set_option
     FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
    WHERE r.rolname = 'vb_owner' AND u.rolname = 'postgres' AND (m.set_option OR m.inherit_option);
   ```

4. Send us the date. We then update `docs/SESSION_HANDOFF.md`: "Applied migrations: 0001–0023".

## If something goes wrong

- The whole step is one transaction, so a failure applies nothing. Send the error message; don't retry with changes.
- Reverse script: `docs/database/rollback/0023_seller_subscriptions.down.sql.draft.txt`. It refuses unless 0023 is the
  latest migration and no shop has a Stripe subscription that Stripe may still bill (cancel those in Stripe first).
