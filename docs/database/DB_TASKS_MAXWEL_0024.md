# Database task for Maxwel: migration 0024 (seller disputes / chargebacks)

**Status:** ready to apply. Written and rehearsed on 2026-12-17; nothing is applied yet. Applied migrations today: 0001–0023.

## What it is

Migration 0024 protects the platform against chargebacks. With Stripe Connect (separate charges and transfers), when a
buyer's bank disputes a payment, Stripe takes the money from the VoxBooths balance. 0024 stores each shop order's share
of a dispute, how much the seller was already paid for it (what can be recovered), and its status. While a shop has an
open or lost dispute, its seller transfers are held.

The API keeps working the same before and after 0024: without it the Chargebacks page reads "not switched on yet",
transfers are not held for disputes, and Stripe dispute webhooks answer 503 so Stripe retries them until 0024 is in.
So it can be applied any time, independently of releases. Nothing in it moves money.

- **File:** `apps/api/db/migrations/0024_seller_disputes.sql`, sha256 `4ef6e25aafeab9bfddf4a34e3e6e01cbbd3453fd124068ddb00d77ea8992bfb6` (also in `manifest.json`).

## What it changes

**New tables in `voxbazaar`** (no existing table changes):

| Table | Purpose | vb_app privileges |
| --- | --- | --- |
| `seller_disputes` | One row per Stripe dispute and shop order: amounts in cents (share, transferred, recoverable), reason, status, staff note and who resolved it | SELECT; INSERT (the dispute fields); UPDATE only `status`, `note`, `resolved_by`, `resolved_at`; no DELETE |
| `seller_dispute_history` | Every status change with the actor, written only by a trigger | SELECT |

**Checks:** amounts are whole cents and not negative; `recovery_cents` ≤ both the share and what was transferred;
status is `open`, `won`, `lost`, `recovered` or `written_off`; `resolved_at` is set exactly for `recovered` and
`written_off`; Stripe ids must look like `dp_…`/`du_…` and `ch_…`/`py_…`; one row per (dispute, shop order); foreign keys
to orders, vendor_orders and shops (ON DELETE RESTRICT).

**Triggers (functions with pinned search_path; EXECUTE revoked from PUBLIC):**
- `seller_disputes_check` (BEFORE INSERT/UPDATE): a row starts as open, won or lost; ids and amounts never change;
  allowed moves are open → won | lost and lost → recovered | written_off only; sets `updated_at`.
- `seller_disputes_record` (AFTER INSERT/UPDATE, SECURITY DEFINER): writes `seller_dispute_history`.

No grants go to PUBLIC, anon or authenticated, and row level security stays off (like 0018 and 0021–0023).

## Rehearsal (done)

- `docs/database/audit/tools/verify-disputes.sh` on a disposable PostgreSQL 16 cluster:
  - 26/26 integration checks (`apps/api/test/disputes.integration.ts`, as `vb_app`), including the transfer hold query;
  - 6/6 reverse checks.
- Please also run `verify-disputes.sh` on your PG 17.11 setup (default `PGBIN=$HOME/pg17.11/bin`) before applying.

## How to apply (same wrapper as 0019–0023)

1. Check the starting point: `SELECT max(id) FROM voxbazaar.schema_migrations;` must return **0023**. Otherwise stop and tell us.
2. Apply in one transaction:

   ```sql
   BEGIN;
   GRANT vb_owner TO postgres WITH INHERIT FALSE, SET TRUE;
   SET LOCAL ROLE vb_owner;
   -- the full contents of 0024_seller_disputes.sql, unchanged
   INSERT INTO voxbazaar.schema_migrations (id, name, sha256)
     VALUES ('0024', '0024_seller_disputes.sql', '4ef6e25aafeab9bfddf4a34e3e6e01cbbd3453fd124068ddb00d77ea8992bfb6');
   RESET ROLE;
   REVOKE vb_owner FROM postgres;
   COMMIT;
   ```

3. Verify (each query should return what its comment says):

   ```sql
   -- 0024 with the sha256 above
   SELECT id, sha256 FROM voxbazaar.schema_migrations ORDER BY id DESC LIMIT 1;
   -- 2 rows
   SELECT table_name FROM information_schema.tables WHERE table_schema = 'voxbazaar'
      AND table_name IN ('seller_disputes', 'seller_dispute_history');
   -- t, t, f, f, f, f: vb_app reads and updates the status, but cannot change amounts, move a row, delete, or write history
   SELECT has_table_privilege('vb_app', 'voxbazaar.seller_disputes', 'SELECT'),
          has_column_privilege('vb_app', 'voxbazaar.seller_disputes', 'status', 'UPDATE'),
          has_column_privilege('vb_app', 'voxbazaar.seller_disputes', 'recovery_cents', 'UPDATE'),
          has_column_privilege('vb_app', 'voxbazaar.seller_disputes', 'shop_id', 'UPDATE'),
          has_table_privilege('vb_app', 'voxbazaar.seller_disputes', 'DELETE'),
          has_table_privilege('vb_app', 'voxbazaar.seller_dispute_history', 'INSERT');
   -- f, f, f, f: nothing for anon or authenticated
   SELECT has_table_privilege('anon', 'voxbazaar.seller_disputes', 'SELECT'),
          has_table_privilege('authenticated', 'voxbazaar.seller_disputes', 'SELECT'),
          has_table_privilege('anon', 'voxbazaar.seller_dispute_history', 'SELECT'),
          has_table_privilege('authenticated', 'voxbazaar.seller_dispute_history', 'SELECT');
   -- 0 rows in both tables right after applying
   SELECT (SELECT count(*) FROM voxbazaar.seller_disputes), (SELECT count(*) FROM voxbazaar.seller_dispute_history);
   -- no rows: postgres can no longer act as vb_owner
   SELECT m.grantor::regrole, m.admin_option, m.inherit_option, m.set_option
     FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
    WHERE r.rolname = 'vb_owner' AND u.rolname = 'postgres' AND (m.set_option OR m.inherit_option);
   ```

4. Send us the date. We then update `docs/SESSION_HANDOFF.md`: "Applied migrations: 0001–0024".

## If something goes wrong

- The whole step is one transaction, so a failure applies nothing. Send the error message; don't retry with changes.
- Reverse script: `docs/database/rollback/0024_seller_disputes.down.sql.draft.txt`. It refuses unless 0024 is the
  latest migration and no dispute is still open or lost.
