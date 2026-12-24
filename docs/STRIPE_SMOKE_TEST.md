# Stripe smoke test before a deploy

Run this **before every deploy that touches Stripe**: the pinned `Stripe-Version`, seller payouts (Connect), checkout
and payments, refunds, the Premium Booth plan, Stripe Tax, or the webhooks. It talks to the Stripe **test** account,
with the same request builders the API uses. Unit tests use a fake Stripe, so only this run shows what Stripe itself
accepts today.

Why: on 2026-12-24 Stripe refused seller account creation (`POST /v1/accounts`, HTTP 400, "Stripe no longer recommends
Accounts v1 for new Connect integrations"). Every test passed, because they all used a fake Stripe. A real call before
the deploy would have shown the problem at once.

## 1. Automatic part (2 minutes)

Who: whoever deploys the API (Railway), on the API service with its Railway variables, after the new code is built and
**before** it serves traffic. It can also run on a computer with the same test variables.

```bash
cd apps/api && bun run stripe:smoke -- --run
```

The script refuses anything but the verified Stripe **test** configuration (`sk_test_…`, the expected `acct_…`, the
credential digest, `PAYMENT_SAFETY_ENABLED=true`). It never touches the database. It does these steps:

| Step | What it proves |
| --- | --- |
| Platform account | The key belongs to the expected Stripe account. |
| Seller account (Accounts v2) | Stripe accepts the exact seller account request the API sends (`POST /v2/core/accounts`), for a synthetic shop `smoke_…`. |
| Onboarding link | Stripe gives an onboarding link that passes the API's own check. |
| Seller status read | The status read the API uses returns the recipient configuration. |
| Card payment | A checkout PaymentIntent exactly as the API creates it ($12.34, card only) succeeds with Stripe's test card `pm_card_visa`. |
| Refund | The payment refunds. |
| Clean-up | The test seller account is closed. A failure here is only a warning: close it by hand in Stripe › Connected accounts. |

Each line says PASS, FAIL, SKIP or WARN. A FAIL shows **Stripe's own message** and its **request id** (`req_…`).
Open the request in the Stripe Dashboard (test mode) › Developers › Logs, search for the request id, and fix the cause
before deploying. The script exits with 1 when a step failed. **Do not deploy on a FAIL.**

The test objects stay in the test account's history: one closed seller account and one refunded $12.34 payment per run.
They are test mode only and move no real money.

## 2. Manual part (only when the change needs it, 10 minutes)

These need a person in a browser, so the script cannot do them.

- [ ] **Seller onboarding end to end** (Connect changes). Use a test seller shop on the preview site.
  1. In My Shop Dashboard › Payouts, press "Set up payouts".
  2. In Stripe's form, use test data: phone `000 000 0000`, SMS code `000000`, SSN last 4 `0000`, date of birth `01/01/1901`, routing `110000000`, account `000123456789`.
  3. Back on the site, the status shows *Active*, or *Onboarding* while Stripe checks.
- [ ] **A real test order** (checkout or payment changes).
  1. Buy one item with card `4242 4242 4242 4242`, any future date, any CVC.
  2. The order shows *Paid*.
  3. In Stripe, the payment has a transfer to the seller (seller with active payouts only).
- [ ] **Webhooks** (webhook changes). In Stripe › Developers › Webhooks, both endpoints show recent deliveries without
  errors: the platform endpoint (`payment_intent.*`, `charge.dispute.*`, `customer.subscription.*`,
  `checkout.session.completed`) and the Connected accounts endpoint (`account.updated`).
- [ ] **Marketplace Admin › Stripe**:
  - "Ready for test payments" shows;
  - "Public details shown to sellers" and "Branding on payout setup" are green;
  - nothing new is listed under "Payout setups needing review".

## 3. After the deploy

Open Marketplace Admin › Stripe once more. If a seller's payout setup stops, it shows under "Payout setups needing
review" with Stripe's message and a link to the request. A setup that Stripe refused can be cleared there once the cause
is fixed (needs database migration 0026).
