# Stripe setup (test mode)

Who: the person who manages the Stripe account and the Railway backend. VoxBooths runs **Stripe test mode only**; live
keys are refused by the API. Never paste keys into chat, screenshots, the repo or Netlify (except the `pk_test_` key).

## 1. Use the right account

1. Sign in at dashboard.stripe.com with the **company (Voxlumedia) account**, not a personal one.
2. Turn on **Test mode** (top right).
3. Settings → Account details: note the account id (`acct_…`).
4. Connect: make sure Connect is enabled (seller payouts use separate charges and transfers). Seller accounts are
   created with **Accounts v2** (recipient configuration, Express Dashboard); Stripe no longer accepts Accounts v1
   creation for new platforms. Nothing extra to switch on: the API pins its own `Stripe-Version`.
5. Sellers see the platform's name and branding while they set up payouts. Fill in:
   - Settings → Business → **Public details**: business name (VoxBooths), website (https) and a support email or phone;
   - Settings → Business → **Branding**: an icon or logo and a brand color (`#1B63E0`).
   Marketplace Admin › Stripe checks both ("Public details shown to sellers", "Branding on payout setup"). They don't
   block test payments; without them, the payout setup pages that Stripe shows sellers carry no VoxBooths name or logo.

## 2. Keys (Developers → API keys, test mode)

| Railway variable | Value |
| --- | --- |
| `STRIPE_SECRET_KEY` | `sk_test_…` (secret) |
| `STRIPE_TEST_PUBLISHABLE_KEY` | `pk_test_…` |
| `STRIPE_TEST_ACCOUNT_ID` | `acct_…` from step 1 |
| `STRIPE_TEST_CREDENTIAL_DIGEST` | SHA-256 pin of the four values above plus the webhook secret (step 3); compute it as below |
| `PAYMENT_SAFETY_ENABLED` | `true` once the above are set |

Compute the digest after steps 2 and 3, with the four variables set in the shell (for example the Railway shell), in `apps/api`:

```bash
bun -e "import('./src/lib/stripe-test-config').then(m => console.log(m.stripeTestCredentialDigest({ stripeTestAccountId: process.env.STRIPE_TEST_ACCOUNT_ID, stripeSecretKey: process.env.STRIPE_SECRET_KEY, stripeTestPublishableKey: process.env.STRIPE_TEST_PUBLISHABLE_KEY, stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET })))"
```

It prints 64 hex characters (not a secret by itself). Recompute it whenever any of those keys changes.

Netlify (web): `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` = the same `pk_test_…` (public by design).

## 3. Webhook (Developers → Webhooks, test mode)

- Endpoint: `https://<railway backend>/api/webhooks/stripe`
- Events: `payment_intent.*`, `account.updated`, `customer.subscription.created`, `customer.subscription.updated`,
  `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `checkout.session.completed`,
  and the chargeback events `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
  `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated` (Marketplace Admin › Chargebacks; needs migration 0024).
- Copy the signing secret (`whsec_…`) into Railway `STRIPE_WEBHOOK_SECRET`.

**Second endpoint for sellers (Connected accounts).** Stripe sends a seller's own account events from a separate
endpoint with its own signing secret. Without it, a seller's payout status changes only when the seller opens or
refreshes My Shop Dashboard › Payouts (the API then re-reads the account from Stripe).

- Add endpoint → listen to events on **Connected accounts**, same URL: `https://<railway backend>/api/webhooks/stripe`
- Event: `account.updated`
- Copy its signing secret into Railway `STRIPE_CONNECT_WEBHOOK_SECRET` (not part of the digest; no recompute needed).
- Events from this endpoint can only update seller account status; anything else it sends is recorded and ignored.

## 4. Premium Booth plan ($19.99/month)

Product catalog → Add product "Premium Booth", recurring price **USD 19.99 monthly**. Put its id (`price_…`) in Railway
`STRIPE_PREMIUM_PRICE_ID`. Settings → Billing → Customer portal: enable it (cancel and update payment method).
Migration 0023 is applied (2026-12-16).

## 5. Stripe Tax (optional)

Tax → Settings: add the origin address and registrations. Then Railway `STRIPE_TAX_ENABLED=1`. Without it, or if Stripe
Tax fails, the per-state rates are used.

## 6. Apple Pay / Google Pay

Settings → Payment methods: Apple Pay and Google Pay on. Register the storefront domain:
`bun run stripe:wallet-domain vox-booths-web.netlify.app` in `apps/api` (or Settings → Payment method domains).

## 7. Check

Marketplace Admin › **Stripe** (`/admin/stripe`, super admin) shows the connected account name and id, test mode, and
each check. "Ready for test payments" means the keys are test keys, belong to the expected account, and Connect works.
Test card: `4242 4242 4242 4242`, any future date, any CVC.

When a seller's payout setup stops, the same page lists it under **Payout setups needing review**: the shop, a plain
reason, what Stripe said (its message, error code and field) and the request id with a link to that request in Stripe's
logs (Developers › Logs). Stripe's own message appears once database migration 0025 is applied.

If Stripe **refused** a setup (HTTP 400, 401, 403 or 404 on its one request), no Stripe account was created. Fix the
cause first (for example a Stripe setting, or the reason in Stripe's message), then press **Clear failed setup** on that
shop. VoxBooths checks Stripe's connected accounts first and clears only when none belongs to the shop; the refused
request is kept on record and the seller can start payout setup again from My Shop Dashboard › Payouts. Setups that
were not refused (no answer from Stripe, or tried more than once) cannot be cleared here: check them in Stripe and ask
the database team. The button appears once database migration 0026 is applied.

## 8. Before a deploy that touches Stripe

Run the smoke test: `cd apps/api && bun run stripe:smoke -- --run`. It creates a seller test account and a refunded
$12.34 test payment with the API's own requests, and shows Stripe's message and request id for any step Stripe refuses.
Steps and the manual checklist: `docs/STRIPE_SMOKE_TEST.md`.
