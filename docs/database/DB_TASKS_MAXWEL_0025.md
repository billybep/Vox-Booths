# Database task for Maxwel: migration 0025 (Stripe error details on the Connect journal)

**Status:** applied to the hosted database on 2026-12-24 (UTC), all verification queries below as expected. Applied migrations: 0001–0026.

## What it is

When Stripe refuses a seller's payout setup (Stripe Connect), the API now keeps what Stripe said on the shop's journal
row in `connect_account_operations` (migration 0012): Stripe's error type, code, parameter, message and request id.
Marketplace Admin › Stripe shows them under "Payout setups needing review", with a link to the request in Stripe's logs.

Background: on 2026-12-24 Stripe refused `POST /v1/accounts` for Vain Luxuries ("Stripe no longer recommends Accounts v1
for new Connect integrations"). The journal kept only an internal code and HTTP 400, so the cause had to be found from a
Stripe Dashboard screenshot.

The API works the same before and after 0025: without it the admin list still shows stopped setups, only without
Stripe's own message. It can be applied any time, independently of releases. Nothing in it sends, retries or moves money.

- **File:** `apps/api/db/migrations/0025_connect_provider_errors.sql`, sha256 `493b1114d78b13fec544102fec2808c6c4be74b119e7c7a34bead44a0ccc3338` (also in `manifest.json`).

## What it changes

**Five new nullable columns on `voxbazaar.connect_account_operations`** (no existing column changes, no new table):

| Column | Check |
| --- | --- |
| `provider_error_type` | `^[a-z_]{1,40}$` |
| `provider_error_code` | `^[a-z0-9_.]{1,80}$` |
| `provider_error_param` | `^[][A-Za-z0-9_.]{1,120}$` (for example `individual[address][line1]`) |
| `provider_error_message` | 1–500 characters |
| `provider_request_id` | `^req_[A-Za-z0-9_]{1,80}$` |

**Grant:** `vb_app` gets UPDATE on these five columns only. It still has no table-wide UPDATE, no DELETE and no
TRUNCATE, so the API's Connect readiness check (`connect-store.ts` `ready()`) stays true. The 0012 trigger is unchanged
and these columns are not part of the protected request identity.

No grants go to PUBLIC, anon or authenticated, and row level security stays off (as in 0012).

## Rehearsal (done)

- `docs/database/audit/tools/verify-connect-provider-errors.sh` on a disposable PostgreSQL 16 cluster, as `vb_app`:
  - before 0025 (0001–0024): 5/5 checks (`apps/api/test/connect-provider-errors.integration.ts`): the API keeps working;
  - after 0025: 13/13 checks: details stored and listed, CHECKs refuse bad values, the request identity stays protected,
    `vb_app` has no table-wide UPDATE/DELETE/TRUNCATE, a later success clears the details;
  - 6/6 reverse checks (columns and grant removed, journal rows kept, 0025 applies again).
- Please also run `verify-connect-provider-errors.sh` on your PG 17.11 setup (default `PGBIN=$HOME/pg17.11/bin`) before applying.

## How to apply (same wrapper as 0019–0024)

1. Check the starting point: `SELECT max(id) FROM voxbazaar.schema_migrations;` must return **0024**. Otherwise stop and tell us.
2. Apply in one transaction:

   ```sql
   BEGIN;
   GRANT vb_owner TO postgres WITH INHERIT FALSE, SET TRUE;
   SET LOCAL ROLE vb_owner;
   -- the full contents of 0025_connect_provider_errors.sql, unchanged
   INSERT INTO voxbazaar.schema_migrations (id, name, sha256)
     VALUES ('0025', '0025_connect_provider_errors.sql', '493b1114d78b13fec544102fec2808c6c4be74b119e7c7a34bead44a0ccc3338');
   RESET ROLE;
   REVOKE vb_owner FROM postgres;
   COMMIT;
   ```

3. Verify (each query should return what its comment says):

   ```sql
   -- 0025 with the sha256 above
   SELECT id, sha256 FROM voxbazaar.schema_migrations ORDER BY id DESC LIMIT 1;
   -- 5
   SELECT count(*) FROM information_schema.columns WHERE table_schema = 'voxbazaar' AND table_name = 'connect_account_operations'
      AND column_name IN ('provider_error_type', 'provider_error_code', 'provider_error_param', 'provider_error_message', 'provider_request_id');
   -- t, t, f, f: vb_app writes the new columns, but still cannot change the request or delete/truncate/update table-wide
   SELECT has_column_privilege('vb_app', 'voxbazaar.connect_account_operations', 'provider_request_id', 'UPDATE'),
          has_column_privilege('vb_app', 'voxbazaar.connect_account_operations', 'provider_error_message', 'UPDATE'),
          has_column_privilege('vb_app', 'voxbazaar.connect_account_operations', 'request_parameters', 'UPDATE'),
          has_table_privilege('vb_app', 'voxbazaar.connect_account_operations', 'UPDATE,DELETE,TRUNCATE');
   -- f, f: nothing for anon or authenticated
   SELECT has_column_privilege('anon', 'voxbazaar.connect_account_operations', 'provider_error_message', 'SELECT'),
          has_column_privilege('authenticated', 'voxbazaar.connect_account_operations', 'provider_error_message', 'SELECT');
   -- no rows: postgres can no longer act as vb_owner
   SELECT m.grantor::regrole, m.admin_option, m.inherit_option, m.set_option
     FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
    WHERE r.rolname = 'vb_owner' AND u.rolname = 'postgres' AND (m.set_option OR m.inherit_option);
   ```

4. Send us the date. We then update `docs/SESSION_HANDOFF.md`: "Applied migrations: 0001–0025". The API picks up the
   columns by itself within a minute; no restart is needed.

## If something goes wrong

- The whole step is one transaction, so a failure applies nothing. Send the error message; don't retry with changes.
- Reverse script: `docs/database/rollback/0025_connect_provider_errors.down.sql.draft.txt`. It refuses unless 0025 is
  the latest migration, keeps the journal rows, and needs an API restart afterwards.
