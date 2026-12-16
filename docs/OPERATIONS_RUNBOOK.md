# Operations: scheduler and alerts

## Scheduler (automatic operator jobs)

The money-safety jobs used to run only by hand. `bun run scheduler` (in `apps/api`) runs them on a timer. Each run starts
the job's own script with `--run` in a child process, so every safety check inside the script is unchanged, a crash
cannot stop the scheduler, and two runs of one job never overlap. A run is stopped after 10 minutes.

| Job | Every | What it does |
| --- | --- | --- |
| `expire-checkouts` | 5 min | Cancels unpaid checkouts past their hold and releases stock (only after Stripe confirms) |
| `recover-transfers` | 15 min | Sends seller transfers whose outcome was uncertain, and held payouts once the hold ends |
| `recover-refunds` | 15 min | Settles refunds whose Stripe outcome was uncertain (never refunds twice) |
| `monitor-payments` | 15 min | Payment monitor; only with `PAYMENT_MONITOR_ENABLED=true` |

Shippo tracking and Bazaar Day reminders already run inside the API. The mail worker keeps its own loop and database
role (`docs/MAIL_WORKER_RUNBOOK.md`).

### Railway setup

1. In the Railway project, add a second service from the same repository (root `apps/api`), with the same variables
   as the API service (use shared variables or "Copy from service").
2. Start command: `bun src/jobs/scheduler.ts --loop`. No public domain is needed.
3. Optional: `SCHEDULER_JOBS=expire-checkouts,recover-transfers` to run only some jobs.
4. Logs show one `scheduled_job` line per run with its exit code (0 done, 2 degraded but handled, else failed).

Run only **one** scheduler service.

## Alerts

Set `ALERT_WEBHOOK_URL` (https) on the API and the scheduler service to a Slack incoming webhook or a Discord channel
webhook. Then:

- an unhandled API error posts one line: the method, path and error kind (never the message, body or database detail);
- a scheduled job that fails posts once, then every 4th failure in a row.

The same alert is sent at most once per 10 minutes, and at most 30 alerts per hour. The URL is a secret: Railway only.
