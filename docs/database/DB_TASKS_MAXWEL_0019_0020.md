# Database tasks for Maxwel: migrations 0019 and 0020

Prepared on 2026-12-14 for the next `dev` → `main` release. Target: the Supabase project, schema `voxbazaar`. Applied
today: **0001–0018**. To apply: **0019, then 0020**. Nothing else.

**Order matters:** apply both **before** `dev` is merged into `main`. Merging `main` makes Railway deploy the new API at
once, and that API reads these columns. The API has a fallback (503 instead of a crash) when they are missing, but
review photos and Bazaar Day descriptions don't work until the migrations are in.

## What is NOT a database task

These features in the same release need **no** database change. Their data lives in tables that already exist:

| Feature | PR | Where its data lives |
|---|---|---|
| Money view for sellers | #159 | Read-only queries on existing tables |
| New-seller payout hold | #160 | `voxbazaar.settings` key `payoutHold` (written by Marketplace Admin) |
| Scheduled featured slots | #161 | `voxbazaar.settings` key `featuredSchedule` (written by Marketplace Admin) |
| Quick Open Your Shop | #162 | `''` in the existing `shops.city`, `shops.state` and `shops.category` columns; approval is blocked by the API until they are set |

Migration 0021 (live booths and push) is the last one; see its section below. Please don't create settings rows by hand: the API uses safe defaults when a key is missing
(hold off, empty schedule).

## Migration 0019: review photos (PR #157)

- **File:** `apps/api/db/migrations/0019_review_photos.sql`, sha256 `a5c01a3a0137e45335b54c3607b28b5acee4c6db200e5adb6473f1cc7add0665` (also in `manifest.json`).
- **Change:** `ALTER TABLE voxbazaar.reviews ADD COLUMN photos jsonb NOT NULL DEFAULT '[]'` with the CHECK
  `reviews_photos_shape`: an array of at most 3 strings, at most 8 KB.
- **Grants:** none new. vb_app already has table-level INSERT on reviews (0004), and gets no UPDATE on `photos`.
- **Existing rows:** they get `'[]'`. No other column, grant or row changes.
- **Rehearsal:** `docs/database/audit/tools/verify-review-photos.sh` on a disposable Postgres 16 cluster, 13/13, including the reverse script.
- **Reverse script:** `docs/database/rollback/0019_review_photos.down.sql.draft.txt`.

## Migration 0020: Bazaar Day details (PR #158)

- **File:** `apps/api/db/migrations/0020_bazaar_day_details.sql`, sha256 `15339bb7d7a5232f0dd72317554e53cb972a0fdcfc4897cc7a6241a3eb513ec6`.
- **New columns on `voxbazaar.bazaar_events`:**
  - `description text NOT NULL DEFAULT ''`, with CHECK `bazaar_events_description_len` (at most 1000 characters);
  - `cancel_reason text`, with CHECK `bazaar_events_cancel_reason_valid`: NULL, or only on a `cancelled` row, not blank, at most 500 characters.
- **Grants to vb_app:** `INSERT (description)` and `UPDATE (description, cancel_reason)` on `voxbazaar.bazaar_events`.
- **Rehearsal:**
  - `verify-bazaar-day-details.sh`: 18/18, including the reverse script.
  - `verify-bazaar-day-api.sh`: 40/40 both with 0020 and without it (`VBX_STOP_AT=0019`).
- **Reverse script:** `docs/database/rollback/0020_bazaar_day_details.down.sql.draft.txt`. It refuses to run if any Bazaar Day already has a description or a cancel reason.

## Migration 0021: live booths, doorbell and web push (PR: see `docs/SESSION_HANDOFF.md` §4)

- **File:** `apps/api/db/migrations/0021_live_booths_and_push.sql`, sha256 `f9e30f8ed32293934a464c25c97a8674a6d1b4b3d654c1581e5c83ba3c9ca370`.
- **New tables in `voxbazaar`:**
  - `push_subscriptions` (endpoint PK, https only; user_id FK; p256dh; auth; created_at; last_used_at);
  - `doorbell_rings` (id, shop_id, user_id, rung_at);
  - `live_sessions` (id, shop_id, title at most 120, room unique, started_at, last_seen_at, ended_at, notified_at), with a partial unique index: one open session per shop.
- **Grants to vb_app:** push_subscriptions SELECT, DELETE, INSERT (endpoint, user_id, p256dh, auth), UPDATE (user_id, p256dh, auth, last_used_at); doorbell_rings SELECT, INSERT (id, shop_id, user_id); live_sessions SELECT, INSERT (id, shop_id, title, room), UPDATE (last_seen_at, ended_at, notified_at).
- **Existing rows:** none change.
- **Rehearsal:** `docs/database/audit/tools/verify-live.sh`, 25/25 integration checks plus 5/5 reverse-script checks.
- **Reverse script:** `docs/database/rollback/0021_live_booths_and_push.down.sql.draft.txt`. It refuses to run if 0021 is not the latest migration or a booth is live.
- **Until applied:** the API answers 503 `FEATURE_UNAVAILABLE` on the live and push writes, and the public reads say "not live".

## How to apply (same method as 0017 and 0018)

1. **Access:** Maxwel uses his own Supabase access; no token from the owner is needed. Never paste credentials in chat or commit them.
2. **Rehearse first** on a local Postgres 17 copy, or with the verify scripts above.
3. **Apply each migration in its own transaction**, 0019 first, then 0020, then 0021:

   ```sql
   BEGIN;
   GRANT vb_owner TO postgres WITH INHERIT FALSE, SET TRUE;
   SET LOCAL ROLE vb_owner;
   -- the full contents of 0019_review_photos.sql, unchanged
   INSERT INTO voxbazaar.schema_migrations (id, name, sha256)
     VALUES ('0019', '0019_review_photos.sql', 'a5c01a3a0137e45335b54c3607b28b5acee4c6db200e5adb6473f1cc7add0665');
   RESET ROLE;
   REVOKE vb_owner FROM postgres;
   COMMIT;
   ```

   For 0020, use the same wrapper with the contents of `0020_bazaar_day_details.sql` and
   `('0020', '0020_bazaar_day_details.sql', '15339bb7d7a5232f0dd72317554e53cb972a0fdcfc4897cc7a6241a3eb513ec6')`.
4. **Verify** (each query should return what its comment says):

   ```sql
   -- 0001 … 0021: the last three are 0021, 0020, 0019
   SELECT id, name FROM voxbazaar.schema_migrations ORDER BY id DESC LIMIT 3;
   -- photos | jsonb | NO | '[]'::jsonb
   SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'voxbazaar' AND table_name = 'reviews' AND column_name = 'photos';
   -- description (NO, ''), cancel_reason (YES, null)
   SELECT column_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'voxbazaar' AND table_name = 'bazaar_events' AND column_name IN ('description', 'cancel_reason');
   -- vb_app: t, t, f, t (INSERT description; UPDATE description and cancel_reason; no INSERT cancel_reason).
   -- has_column_privilege, not information_schema.column_privileges: on hosted Supabase that view only
   -- shows grants involving the current role, and these were granted by vb_owner, so it returns no rows.
   SELECT has_column_privilege('vb_app', 'voxbazaar.bazaar_events', 'description', 'INSERT')   AS ins_description,
          has_column_privilege('vb_app', 'voxbazaar.bazaar_events', 'description', 'UPDATE')   AS upd_description,
          has_column_privilege('vb_app', 'voxbazaar.bazaar_events', 'cancel_reason', 'INSERT') AS ins_cancel_reason,
          has_column_privilege('vb_app', 'voxbazaar.bazaar_events', 'cancel_reason', 'UPDATE') AS upd_cancel_reason;
   -- 3 rows: doorbell_rings, live_sessions, push_subscriptions
   SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'voxbazaar' AND table_name IN ('push_subscriptions', 'doorbell_rings', 'live_sessions') ORDER BY 1;
   -- no rows: postgres can no longer act as vb_owner (no SET and no INHERIT membership left).
   -- PostgreSQL 16+ keeps a separate admin-only membership for the role's creator
   -- (grantor supabase_admin, ADMIN true, INHERIT false, SET false); it is expected and not filtered in.
   SELECT m.grantor::regrole, m.admin_option, m.inherit_option, m.set_option
     FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
    WHERE r.rolname = 'vb_owner' AND u.rolname = 'postgres' AND (m.set_option OR m.inherit_option);
   ```

5. **After:** update `docs/SESSION_HANDOFF.md` §4: "Applied migrations: 0001–0021", with the date.

## If something goes wrong

- If a transaction fails, nothing is applied, because the whole step is one transaction. Send the error message; don't retry with changes.
- To undo after a successful apply, run the reverse scripts as `vb_migrator` with `SET LOCAL ROLE vb_owner`: **0020 first, then 0019**. Undo 0020 before any Bazaar Day gets a description.
