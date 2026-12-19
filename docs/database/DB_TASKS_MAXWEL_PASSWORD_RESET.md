# DB task for Maxwel: password-reset email delivery

No new migration. The API change (PR #200) only starts calling functions that 0009/0011 already created and granted.
Password reset stays off (`PASSWORD_RESET_ENABLED=false`) until the steps below are done and the owner turns it on.

## What we need from the database side

1. **Confirm the grants are in place** (read-only checks on the hosted database):
   ```sql
   select has_function_privilege('vb_app', 'voxbazaar.request_password_reset(text)', 'EXECUTE')      as app_request,  -- expect t
          has_function_privilege('vb_app', 'voxbazaar.complete_password_reset(text, text)', 'EXECUTE') as app_complete, -- expect t
          has_function_privilege('vb_mailer', 'voxbazaar.claim_outbox(integer)', 'EXECUTE')          as mailer_claim, -- expect t
          has_table_privilege('vb_mailer', 'voxbazaar.mail_outbox', 'SELECT')                          as mailer_table; -- expect f
   ```
2. **A login for the mail worker**: `vb_mailer` with its own random password and no other role membership (the worker
   refuses to run otherwise; see `docs/MAIL_WORKER_RUNBOOK.md`, "Configuration"). If it already exists from the 0011
   canary, reuse it.
3. **Hand over the connection string** for `vb_mailer` (Session Pooler, `verify-full`, same CA as the API) to whoever sets up
   the Railway mail worker service, through the password manager, never chat or email. It goes into `MAIL_WORKER_DATABASE_URL`.

## After the owner turns it on (optional check)

Counts only, no emails or tokens:
```sql
select count(*) filter (where sent_at is not null) as sent,
       count(*) filter (where dead_at is not null) as dead
from voxbazaar.mail_outbox where template = 'password_reset' and created_at > now() - interval '1 day';
```
