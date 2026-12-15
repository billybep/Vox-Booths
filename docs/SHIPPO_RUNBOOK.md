# Shippo runbook (going live and day-to-day)

How to switch on shipping with Shippo, how the tracking pieces run, and what to check when something looks stuck.
Design: `docs/SHIPPO_INTEGRATION_PLAN.md`. API: `docs/API_CONTRACT.md` › "Shipping with Shippo".

Without these settings, everything stays off: sellers see flat-rate shipping only, the label and tracking routes answer
503 `SHIPPING_UNAVAILABLE`, the webhook answers 404 and no tracking worker runs.

## 1. Before you start

- Migration **0022** applied by the DB team (done) (`docs/database/DB_TASKS_MAXWEL_0022.md`). Before 0022, the shipping routes answer
  503 or empty lists, and nothing breaks.
- A Shippo account owned by VoxBooths, with a payment method for labels. VoxBooths pays for labels; the cost is taken
  out of the seller's transfer.

## 2. Settings (API host only, never in the web app)

| Variable | Value |
| --- | --- |
| `SHIPPO_API_TOKEN` | Start with the **test** token (`shippo_test_…`). Test labels are free and no carrier gets them. Switch to the live token only after section 5 |
| `SHIPPO_WEBHOOK_TOKEN` | A random secret, 32–128 characters of `A-Z a-z 0-9 _ -`. Generate one with `openssl rand -hex 32` |
| `TRACKING` | Leave unset. `off` stops the in-process tracking worker (for example when you run the job on a schedule instead) |

The API refuses a live token in test mode (and the other way round) when it starts; see `apps/api/src/lib/shippo.ts`.

## 3. Register the webhook in Shippo

In the Shippo dashboard: **Settings › Webhooks › Add webhook** (names may differ slightly; verify in the dashboard).

- URL: `https://<api host>/api/webhooks/shippo?token=<SHIPPO_WEBHOOK_TOKEN>`
- Events: `track_updated`, `transaction_updated` and `transaction_created`
- Add it once for test mode and once for live mode when you switch.

The token lives in the URL because Shippo doesn't sign webhooks. Treat the full URL as a secret: don't paste it into
tickets or chat. To rotate it, set a new `SHIPPO_WEBHOOK_TOKEN`, restart the API, then change the URL in Shippo. The
reconcile job covers updates that arrive during the switch.

The route stores only the event type and the object id. It never trusts the body: the processor fetches the label
from Shippo again before changing anything.

## 4. How tracking runs

| Piece | What it does | Where |
| --- | --- | --- |
| Webhook | Stores the event (deduplicated) and answers at once | `apps/api/src/routes/shippo-webhook.ts` |
| Event processor | Every 60 s: fetches each stored event's label or tracking from Shippo and applies it. Up to 5 tries per event | `apps/api/src/lib/shippo-tracking.ts` |
| Reconcile | Every 15 min: re-checks labels with no update for 6 hours (up to 60 days after purchase) and retries voids the carrier hasn't settled | same file |
| Effects | First `in_transit`/`delivered` → shop order `shipped` + buyer email. `delivered` → shop order `delivered` → seller transfer (payout − label) | `apps/api/src/lib/tracking-worker.ts` |

The API runs the processor and reconcile itself when `SHIPPO_API_TOKEN` is set. To run them once by hand (for example
after downtime):

```bash
cd apps/api && bun src/jobs/shippo-tracking.ts --run
```

It prints `{ events, reconcile }` counts. It is safe to run while the API is running: every event and label is claimed
before it is processed, and the database functions ignore a status the label already has.

## 5. Going live checklist

1. With the **test** token: a seller adds a ship-from address and a package size, buys a label for a paid test order,
   downloads the PDF and voids it. Check that the label host in the PDF link is one the API allows
   (`*.goshippo.com` or `*.amazonaws.com`); if not, update `labelUrlAllowed` in `apps/api/src/routes/labels.ts`.
2. Buy a second test label and use Shippo's test tracking numbers to send `TRANSIT` then `DELIVERED`. Check in
   Marketplace Admin › Shipments that the status moves, and in Finance that the transfer is payout − label.
3. Switch to the live token, add the live webhook, and buy one real low-cost label to confirm billing.

## 6. When something looks stuck

Marketplace Admin › **Shipments** shows each label's status, when it was last checked, and how many webhook events are
waiting.

| What you see | What to do |
| --- | --- |
| "Carrier updates waiting … retrying" | Usually Shippo was briefly unreachable; the processor retries. If it stays, check the API logs for `shippo_event_failed` (status codes only, no addresses) |
| "… gave up after 5 tries" | The reconcile job still checks those labels every 6 hours. Run the job by hand (section 4) once the cause is fixed |
| Status `void_requested` for days | The carrier hasn't decided. Reconcile asks again; a refused void keeps the label and its cost |
| Status `failure` or `returned` | A carrier problem. Contact the seller; the shop order status is not changed automatically |
| A label never moves from `label_purchased` | The package may not have been scanned yet. After 60 days it is no longer polled |
