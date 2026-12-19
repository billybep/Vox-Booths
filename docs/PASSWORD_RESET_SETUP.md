# Turning on Forgot password

Forgot password sends a one-hour link by email. It is **off** (`PASSWORD_RESET_ENABLED=false`): the page says reset is
unavailable and the API answers 503 without looking anything up. Turn it on only when every step below is done, otherwise
links are queued but never sent.

How it works: the API asks the database (`request_password_reset`) to queue a link; a separate **mail worker** service
sends queued links through Resend every few seconds; the link opens `/reset-password`, which sets the new password and signs
out every device. The answer is the same whether the email has an account or not, and the database sends at most 3 links per
account per hour.

## Steps

1. **Resend** (company account): verify the sending domain and create an API key. See `docs/HANDOVER_CHECKLIST.md` §4.
2. **Database login for the worker** (DB team): the `vb_mailer` login and its connection string. Task: `docs/database/DB_TASKS_MAXWEL_PASSWORD_RESET.md`.
3. **Mail worker service on Railway**: a new service from the same repository, root `apps/api`, start command
   ```
   bun --no-env-file src/jobs/mail-outbox-worker.ts --loop
   ```
   with these variables (secrets only in Railway):
   - `MAIL_WORKER_DATABASE_URL` = the `vb_mailer` connection string from step 2 (not the API's `DATABASE_URL`)
   - `DATABASE_CONNECTION_MODE`, `DATABASE_SSL_MODE`, `DATABASE_SSL_CA_FILE`, `DATABASE_SCHEMA` = same as the API
   - `RESEND_API_KEY`, `MAIL_FROM` = same as the API
   - `WEB_URL` = the website address, e.g. `https://voxbooths.com` (the link goes to `<WEB_URL>/reset-password`)
   - `MIGRATION_DATABASE_URL` must **not** be set
   Details and log events: `docs/MAIL_WORKER_RUNBOOK.md`.
4. **API service on Railway**: set `PASSWORD_RESET_ENABLED=true` and redeploy.
5. **Test** with your own account: `/forgot-password` → email arrives within a minute → link → new password → sign in.
   The worker log shows `mail_outbox_sent`.

To turn it off again, set `PASSWORD_RESET_ENABLED=false` on the API (the worker can keep running).

## If something is wrong

- Page still says "unavailable": `PASSWORD_RESET_ENABLED` is not `true` on the API, or the API was not redeployed.
- Page says "sent" but no email: check the worker is running and its log (`mail_worker_disabled` = no `RESEND_API_KEY`;
  `mail_outbox_provider_unauthorized` = wrong Resend key; refused at start = wrong database login).
- API log `password_reset_unavailable` with `42501`: the database grant from migration 0011 is missing (DB team).
