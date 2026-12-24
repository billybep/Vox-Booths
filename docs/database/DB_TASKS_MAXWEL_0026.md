# Database task for Maxwel: migration 0026 (clear a refused Connect setup)

**Status:** ready to apply **after 0025** (`DB_TASKS_MAXWEL_0025.md`). Written and rehearsed on 2026-12-24; nothing is
applied yet. Applied migrations today: 0001–0024.

## What it is

A shop has one Stripe Connect journal row (`connect_account_operations`, migration 0012). When Stripe refuses the account
request, the row stops in review and the seller cannot start payout setup again. Until now only the database owner could
clear it, by hand (as for Vain Luxuries on 2026-12-24, when Stripe refused Accounts v1 with HTTP 400).

With 0026, Marketplace Admin › Stripe can clear such a setup with **Clear failed setup**. A refused request created nothing
at Stripe (Stripe saves no idempotent result for a request that failed validation or was not allowed), so there is no
account to find. **Nothing is deleted**: the old request is kept as a clearance record, and the journal row becomes a
fresh, never-sent request with a new key, so the seller can start again.

The API works the same before and after 0026: without it the button is not shown and the route answers 503. It can be
applied any time after 0025. Nothing in it sends a request or moves money.

- **File:** `apps/api/db/migrations/0026_connect_operation_clearances.sql`, sha256 `eb74f07fade101da9c5e30a29bf4b62273740b05f56b7e7802193d71eb874047` (also in `manifest.json`).

## What it changes

1. **New table `voxbazaar.connect_operation_clearances`**: one row per cleared setup.
   - It holds the old request and its outcome: key, platform, API version, parameters and hash, state, attempts, dispatch, last error, HTTP status and Stripe's error details.
   - It also holds the new key, who cleared it, an optional reason (at most 300 characters) and when.
   - The old and the new key are each unique.
   - `vb_app` may only read it (SELECT).
2. **New function `voxbazaar.rearm_connect_operation(shop, expected key, new key, platform, API version, parameters, hash, cleared by, reason)`**.
   - It is `SECURITY DEFINER` with the pinned `search_path`, and returns true or false.
   - Under lock (shop, payout account, journal row, in the same order as the API), it clears only when every one of these holds:
     - the row waits for review (`needs_reconciliation`, `review`);
     - it had exactly **one** attempt;
     - Stripe **answered** that attempt with HTTP **400, 401, 403 or 404**;
     - no account id was ever seen (linked or candidate) and no request holds the row;
     - the shop has **no** Stripe account bound;
     - the key is the one the caller read.
   - Otherwise it returns false and changes nothing.
   - EXECUTE is revoked from PUBLIC and granted to `vb_app`.
3. **`voxbazaar.protect_connect_operation()` (the 0012 trigger function) is replaced** with the same checks plus one allowed change of identity.
   - That change is the re-arm above, and only in the transaction that wrote its clearance record, for exactly that old and new key.
   - Every other identity change is still refused, even by a superuser.

`vb_app` still has no UPDATE on the identity columns and no table-wide UPDATE, DELETE or TRUNCATE, so the API's Connect
readiness check (`connect-store.ts` `ready()`) stays true. No grants go to PUBLIC, anon or authenticated, and row level
security stays off (as in 0012).

## Rehearsal (done)

- `docs/database/audit/tools/verify-connect-clearances.sh` on a disposable PostgreSQL 16 cluster, as `vb_app`:
  - before 0026 (0001–0025): 4/4 checks (`apps/api/test/connect-clearances.integration.ts`): clearing is unavailable and the API keeps working;
  - after 0026: 19/19 checks. Among them:
    - direct writes stay refused;
    - the trigger refuses an identity change without a clearance, or with one from another transaction;
    - the function refuses an uncertain outcome, HTTP 409, a second attempt and a wrong key;
    - a refused setup is cleared and its old request is kept;
    - the new request is claimed and dispatched under the unchanged rules;
    - `vb_app` gains no write privilege and PUBLIC cannot call the function;
  - 9/9 reverse checks. The reverse refuses while clearance records exist; otherwise it puts back the 0012 trigger function and keeps the journal rows. Then 0026 applies again.
- `verify-connect-provider-errors.sh` (0025) still passes: 5/5, 13/13, 6/6.
- Please also run `verify-connect-clearances.sh` on your PG 17.11 setup (default `PGBIN=$HOME/pg17.11/bin`) before applying.

## How to apply (same wrapper as 0019–0025)

1. Check the starting point: `SELECT max(id) FROM voxbazaar.schema_migrations;` must return **0025**. Otherwise stop and tell us.
2. Apply in one transaction:

   ```sql
   BEGIN;
   GRANT vb_owner TO postgres WITH INHERIT FALSE, SET TRUE;
   SET LOCAL ROLE vb_owner;
   -- the full contents of 0026_connect_operation_clearances.sql, unchanged
   INSERT INTO voxbazaar.schema_migrations (id, name, sha256)
     VALUES ('0026', '0026_connect_operation_clearances.sql', 'eb74f07fade101da9c5e30a29bf4b62273740b05f56b7e7802193d71eb874047');
   RESET ROLE;
   REVOKE vb_owner FROM postgres;
   COMMIT;
   ```

3. Verify (each query should return what its comment says):

   ```sql
   -- 0026 with the sha256 above
   SELECT id, sha256 FROM voxbazaar.schema_migrations ORDER BY id DESC LIMIT 1;
   -- t, t: the table and the function exist
   SELECT to_regclass('voxbazaar.connect_operation_clearances') IS NOT NULL,
          to_regprocedure('voxbazaar.rearm_connect_operation(text,text,text,text,text,jsonb,text,text,text)') IS NOT NULL;
   -- t, f, t, f: vb_app reads clearances but cannot write them, may call the function, PUBLIC may not
   SELECT has_table_privilege('vb_app', 'voxbazaar.connect_operation_clearances', 'SELECT'),
          has_table_privilege('vb_app', 'voxbazaar.connect_operation_clearances', 'INSERT,UPDATE,DELETE,TRUNCATE'),
          has_function_privilege('vb_app', 'voxbazaar.rearm_connect_operation(text,text,text,text,text,jsonb,text,text,text)', 'EXECUTE'),
          has_function_privilege('public', 'voxbazaar.rearm_connect_operation(text,text,text,text,text,jsonb,text,text,text)', 'EXECUTE');
   -- f, f: still no table-wide write and no UPDATE on the request for vb_app
   SELECT has_table_privilege('vb_app', 'voxbazaar.connect_account_operations', 'UPDATE,DELETE,TRUNCATE'),
          has_column_privilege('vb_app', 'voxbazaar.connect_account_operations', 'operation_key', 'UPDATE');
   -- f, f: nothing for anon or authenticated
   SELECT has_table_privilege('anon', 'voxbazaar.connect_operation_clearances', 'SELECT'),
          has_table_privilege('authenticated', 'voxbazaar.connect_operation_clearances', 'SELECT');
   -- 0 rows right after applying
   SELECT count(*) FROM voxbazaar.connect_operation_clearances;
   -- no rows: postgres can no longer act as vb_owner
   SELECT m.grantor::regrole, m.admin_option, m.inherit_option, m.set_option
     FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
    WHERE r.rolname = 'vb_owner' AND u.rolname = 'postgres' AND (m.set_option OR m.inherit_option);
   ```

4. Send us the date. We then update `docs/SESSION_HANDOFF.md`: "Applied migrations: 0001–0026". No API restart is needed.

## If something goes wrong

- The whole step is one transaction, so a failure applies nothing. Send the error message; don't retry with changes.
- Reverse script: `docs/database/rollback/0026_connect_operation_clearances.down.sql.draft.txt`. It refuses unless 0026
  is the latest migration and no clearance record exists (they are the only record of the refused requests); it keeps
  the journal rows and puts back the 0012 trigger function.
