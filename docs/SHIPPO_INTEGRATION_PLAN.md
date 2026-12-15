# Shippo integration plan

**Status:** in progress (2026-12-15). Built: the server-only client (#167), migration 0022 (#168, applied by the DB team separately), seller shipping setup (#169), live rates at checkout (#170) labels with the transfer deduction (#171) and tracking: webhook, event processor, reconciliation job, buyer tracking line and Marketplace Admin › Shipments (tracking PR; runbook `docs/SHIPPO_RUNBOOK.md`). Remaining: nothing in code; going live needs the keys and the steps in the runbook. The client's wire format was checked against Shippo's official SDK (npm `shippo` 2.19.1). The migration is numbered **0022**, not 0014, because 0014–0021 are taken. Label file hosts are limited to `*.goshippo.com` and `*.amazonaws.com` **(verify** against the first test label**)**. **Date:** 2026-11-23. **Base:** `main` at `9c41707`.
**Sources:** `CLAUDE.md`; `docs/VoxBazaar-Project-brief  (1).md` (§5 integrations, §7 stack: "Shippo: USPS, UPS, FedEx; rates, labels, tracking", §10 sprint 6); `docs/API_CONTRACT.md`; `apps/web/src/seller/Shipping.tsx`; `apps/api/src/lib/quote.ts`; `apps/api/src/routes/orders.ts`, `seller.ts`; `apps/api/src/lib/transfers.ts`; migrations 0001, 0005 and 0007.

Statements about Shippo's own API are marked **(verify)**. They must be checked against Shippo's current documentation before implementation.

**Checked on 2026-11-23** against Shippo's "Webhook security" page (`docs.goshippo.com/tracking/webhook-security`):
- the test-mode token prefix;
- the webhook security options;
- how long Shippo waits for a response, and how often it retries.

These are no longer marked **(verify)**.

## 0. Today, on `main`

| Area | Behaviour |
| --- | --- |
| Shipping price | One flat rate per shop per order (`shops.shipping.flatRateCents`), optional free-over amount, optional free local pickup (`lib/quote.ts`). Calculated only by the backend. |
| Order model | `orders` → `vendor_orders` (one per shop) → `order_items`. Each vendor order stores `shipping_cents`, `carrier`, `tracking`, `status`, `history`. |
| Fulfilment | The seller types a carrier and tracking number and marks the vendor order `shipped`, then `delivered` (`PATCH /api/seller/orders/:id`). |
| Status rules | Enforced by trigger `vendor_orders_check_transition` (0005), with history in `order_status_history`. |
| Payout | 0007 enforces `payout_cents = subtotal_cents + shipping_cents − platform_fee_cents`. Buyer-paid shipping goes to the seller. A Stripe transfer of exactly `payout_cents` is queued when the vendor order reaches `delivered` or `picked_up` (`lib/transfers.ts`). |
| Seller address | The full business or home address exists only in `verifications.data` (INFORM). Public DTOs show city and state only. |
| UI | `/studio/shipping` already says that real-time rates and labels "are planned with the Shippo integration". |

## 1. Scope

**In scope (Phase 1, sprint 6):**
1. **Live rates per VendorOrder at checkout.**
   - When a shop has live rates switched on, the quote shows that shop's USPS, UPS and FedEx service options for the buyer's address. The buyer picks one per shop.
   - Each shop in a multi-vendor bag gets its own rates, because each maker ships separately.
2. **Label purchase by the seller.**
   - From My Orders the seller picks a package and service and buys a label through VoxBazaar's Shippo account. They then download the label (PDF, 4×6).
   - The seller can void an unused label.
3. **Tracking by webhook.** Shippo tracking updates move a shipment through its own statuses. `delivered` moves the vendor order to `delivered`, which queues the seller transfer exactly as today.
4. **Carriers:** USPS, UPS and FedEx, as far as the company Shippo account has them enabled (§6).
5. **Flat-rate fallback.** Shops that don't switch live rates on behave exactly as today. A shop that does switch them on still falls back to its flat rate, with no checkout failure, when Shippo is unavailable, times out, returns no rates, or the destination can't be rated. The quote states which method applied.

**Out of scope (later):**
- international shipping and customs;
- insurance and signature options;
- returns labels;
- multi-parcel shipments;
- pickup scheduling;
- sellers using their own Shippo account;
- shipping-tax rules beyond today's (Stripe Tax, separate plan);
- the mobile app.

## 2. Data model (proposed migration `0014_shipping_shippo`, for the Database team, not applied)

> **Built as migration 0022 (2026-12-15)**, `apps/api/db/migrations/0022_shipping_shippo.sql`; task for the database team: `docs/database/DB_TASKS_MAXWEL_0022.md`. Differences from the proposal below:
> - The repository's migration policy forbids `DROP`, so the 0003 and 0007 payout checks are **kept**. `payout_cents` stays the seller's earnings. `label_cost_cents` is recorded beside it, with CHECK `label_cost_cents <= payout_cents`, and **the seller transfer is `payout_cents - label_cost_cents`**. The labels PR must change `lib/transfers.ts` and the Money view to use that amount, and skip the transfer when it is 0.
> - One `shop_addresses` table holds both the ship-from and the return address (`kind`), with the home-address acknowledgement (`home_ack_at`) required for a home return address (§6a).
> - `shipping_method` is `'flat'` or `'live'`. Pickup is still told by `vendor_orders.delivery`, so an API without the shipping routes inserts vendor orders unchanged.
> - Void is two functions: `request_label_void` (seller) and `settle_label_void` (Shippo's answer).
> - Webhook events are deduplicated by a `dedupe_key` (sha256 that the API computes).

**Numbering:** #84 uses 0008–0013, so the next free number is **0014**. It must be written by the DB team in the repository's migration format (manifest, rollback, privilege review). Nothing here is applied.

**Principles:**
- Money is always integer cents.
- Statuses are enumerated with `CHECK` constraints, transitions are validated by trigger and recorded in a history table (rule 9).
- `vb_app` changes money columns only through reviewed `SECURITY DEFINER` functions, as in 0008–0013.
- Every row is reachable from a `shop_id` for tenant checks (rule 8).

| Table / change | Purpose and key columns |
| --- | --- |
| `shop_ship_from_addresses` (private) | The address labels are bought from: `id`, `shop_id` FK, `name`, `line1`, `line2`, `city`, `state`, `zip`, `phone`, `is_home_address`, `shippo_address_id`, `validated_at`, timestamps. **Never in a public DTO.** `vb_app` reads it only for the owning shop. See §5 for the return-address decision. |
| `shop_parcel_presets` | Package sizes the seller reuses: `id`, `shop_id`, `name`, `length_tenths_in`, `width_tenths_in`, `height_tenths_in`, `weight_oz` (integers; tenths of an inch avoid fractions). Product `weight_oz` stays the per-item weight. |
| `shops.shipping` (JSON, existing) | New keys: `liveRates: boolean` (default false) and `defaultParcelPresetId`. Existing keys and the flat-rate path are unchanged. |
| `shipping_rate_quotes` | Rates offered at checkout: `id` (our quote id, sent to the client), `shop_id`, `context_hash` (destination, lines and quantities), `shippo_shipment_id`, `shippo_rate_id`, `carrier`, `service_token`, `service_name`, `amount_cents` (int ≥ 0), `currency` (`'USD'`), `estimated_days`, `expires_at`, `consumed_by_vendor_order_id` (nullable, unique). |
| `vendor_orders` | New: `shipping_method` (`'flat'`, `'live'` or `'pickup'`), `shipping_rate_quote_id` (nullable FK), and `label_cost_cents int NOT NULL DEFAULT 0 CHECK (label_cost_cents >= 0)`. **The 0007 check changes** to `payout_cents = subtotal_cents + shipping_cents − platform_fee_cents − label_cost_cents`, so existing rows (label cost 0) still satisfy it. |
| `shipments` | One row per purchased label (a replacement label is a new row): `id`, `vendor_order_id` FK, `shop_id` (denormalised for isolation), `status`, `carrier`, `service_token`, `tracking_number`, `tracking_url`, `shippo_transaction_id` (unique), `shippo_rate_id`, `label_cost_cents` (int ≥ 0), `parcel` (validated JSON), `purchased_by`, `voided_at`, timestamps. The Shippo label URL is not exposed directly (§3). |
| `shipment_status` enum and transition trigger | `label_purchased → in_transit → delivered`, `in_transit → returned`, `in_transit → failure → in_transit`, `label_purchased → void_requested → voided`, `void_requested → label_purchased` (void refused). Any other change raises `VBX_INVALID_TRANSITION`. |
| `shipment_status_history` | `shipment_id`, `from_status`, `to_status`, `source` (`'seller'`, `'webhook'`, `'admin'`), `carrier_status` (Shippo's raw tracking status), `at`. |
| `shippo_webhook_events` | Inbox, dedupe and audit: `id`, `event_type`, `object_id`, `authenticated_by` (`'url_token'` or `'url_token+hmac'`), `received_at`, `status` (`'pending'`, `'processed'`, `'ignored'`, `'failed'`), `attempts`, `processed_at`, `outcome`. The webhook only inserts a row and answers. A background processor handles `pending` rows (§5). **No payload containing addresses is stored**: processing re-fetches by `object_id`. |
| `shipments.last_tracking_check_at` | Used by the reconciliation job (§5) to re-fetch tracking for shipments that haven't had an update. |

**Functions (SECURITY DEFINER, granted to `vb_app`):**
- `record_label_purchase(...)`:
  - under the vendor-order lock, checks the shop owns the order, the order is paid and `awaiting_shipment`, and **no transfer operation exists yet**;
  - inserts the shipment, adds `label_cost_cents` and lowers `payout_cents` in one statement;
  - refuses if the payout would go below 0.
- `record_label_void(...)` reverses that adjustment, under the same lock.
- `apply_tracking_status(...)` applies a shipment transition, writes the history row, and moves the vendor order from `shipped` to `delivered` when the shipment is delivered.

**`seller_transfer_operations` is unchanged:** it still transfers exactly `payout_cents`, which already includes the label deduction.

## 3. API (additive only; existing paths and fields unchanged)

In the `docs/API_CONTRACT.md` format. Envelopes and status codes follow `CLAUDE.md`.

| Method | Path | Change |
| --- | --- | --- |
| POST | `/api/checkout/quote` | **Request (optional):** `destination.line1`, `destination.city` (needed for live rates **(verify** whether city, state and ZIP alone are enough to rate**)**). **Response:** each `shops[]` entry adds `shippingMethod: 'flat' \| 'live' \| 'pickup'` and, for live, `shippingOptions: [{ quoteId, carrier, service, amountCents, estimatedDays, expiresAt }]` plus `selectedQuoteId`. `shippingCents` stays the authoritative amount for the selected option. |
| POST | `/api/orders` | **Request (optional):** `shipping: { [shopId]: { quoteId } }`. Without it, behaviour is unchanged (flat rate). **New errors:** 409 `SHIPPING_RATE_EXPIRED` and 409 `SHIPPING_RATE_CHANGED`, with `details[].field = shopId`; the client re-quotes. The server re-validates `context_hash`, expiry and shop ownership, and uses only the stored `amount_cents`. |
| GET | `/api/orders/:id` and `/api/orders` | `vendorOrders[]` adds `shipment: { carrier, service, trackingNumber, trackingUrl, status, estimatedDelivery } \| null`. No label URL and no ship-from address. |
| GET / PUT | `/api/seller/shipping` | Adds `liveRates`, `defaultParcelPresetId`, `parcelPresets[]` and `shipFrom` (the seller's own private address, returned only to the owner). PUT validates the address through Shippo **(verify** address validation**)**. |
| POST | `/api/seller/orders/:id/label-rates` | `{ parcelPresetId \| parcel }` → current rates for that vendor order (a new Shippo shipment; checkout rates have usually expired by then). |
| POST | `/api/seller/orders/:id/labels` | `{ rateId }` → `{ shipment }`. Buys the label and records the cost. **Errors:** 409 `LABEL_EXCEEDS_PAYOUT`, 409 `PAYMENT_NOT_CONFIRMED` (existing rule), 409 `ORDER_NOT_AWAITING_SHIPMENT`, 503 `SHIPPING_UNAVAILABLE`. |
| GET | `/api/seller/shipments/:id/label` | Streams the label PDF through the API (seller and owner only, `Cache-Control: no-store`), so the Shippo label URL is never exposed. |
| POST | `/api/seller/shipments/:id/void` | Requests a void for an unused label **(verify** Shippo's label refund window and process**)**. |
| GET | `/api/seller/orders` | Each vendor order adds `shipment` and `labelCostCents`. `payoutCents` already reflects the deduction. |
| POST | `/api/webhooks/shippo?token=<secret>` | Tracking and transaction events (§5). The self-generated token is part of the URL registered with Shippo, which sends it back as a query parameter. The route only checks the token (and the HMAC once provisioned), stores the event and answers `{ data: { received: true } }` within Shippo's roughly 3-second window. Processing happens later. |
| GET | `/api/admin/shipments?status=` | Staff view (`orders:read`). Finance (`/api/admin/finance`) adds `labelCostsCents`. |

**Vendor order status:**
- Buying a label fills `carrier` and `tracking`. The seller can still mark `shipped` manually.
- The first `in_transit` tracking event moves `awaiting_shipment` to `shipped` automatically.
- `delivered` from tracking moves the vendor order `shipped` to `delivered` and queues the transfer, through the existing path.
- Manual `delivered` stays allowed, as today, for flat-rate shops.

## 4. Money flow (backend only; Stripe Connect separate charges and transfers)

1. **Buyer pays shipping:** the selected live rate (`shipping_rate_quotes.amount_cents`) or the shop's flat rate becomes `vendor_orders.shipping_cents`, inside the one charge for the whole order. This is unchanged in structure.
2. **Who pays for labels:**
   - **Recommended:** VoxBazaar's company Shippo account pays Shippo, with billing on the company's payment method. The cost is recovered from that vendor order's seller transfer (`label_cost_cents` lowers `payout_cents` before any transfer exists).
   - The seller never handles money with Shippo, and no funds are pooled for manual payouts (rule 4): the transfer is simply smaller.
3. **Label cost vs. shipping collected:**
   - If the seller picks a dearer service than the buyer paid for, the seller absorbs the difference.
   - If cheaper, the seller keeps it. This matches how flat rates work today.
   - The label UI shows "Buyer paid $X · Label $Y · Your payout after label $Z" before purchase.
4. **Limits:** a label can't be bought once a transfer exists, or if it would make the payout negative (409). Voiding a label before transfer reverses the deduction.
5. **Refunds:**
   - Buyer refunds are unchanged (capped at subtotal + shipping + tax).
   - If a vendor order is refunded or cancelled after a label was bought and no transfer happens, the label cost is a VoxBazaar loss unless the label is voided.
   - **Recommended:** the cancel and refund flows offer "void label" first.
   - **Owner decision:** whether to record a seller debt for an unvoidable label.
6. **Platform fee:** unchanged. It is still a percentage of `subtotal_cents` only, so label costs don't change the fee.
7. **Tax:** today's fallback tax applies to subtotal + shipping. Shipping taxability by state belongs to the Stripe Tax plan.
8. **Amount parsing:** Shippo returns amounts as decimal strings **(verify)**. Convert with a string parser into integer cents (as `lib/priceFilter.ts` does), never with floats. Reject any currency other than USD.

Payments, payouts and tax changes need tests and two reviewers (brief §9).

## 5. Security

| Topic | Rule |
| --- | --- |
| **Shippo token** | `SHIPPO_API_TOKEN` exists only in the API server environment. It is never sent to web or mobile, never logged and never in Git. Test mode uses API tokens starting with `shippo_test_`. Like the Stripe test guard, outside production the API accepts only a token with that prefix and refuses any other at startup. Production needs an explicit `SHIPPO_LIVE_APPROVED=true` to accept a non-test token. If the token is missing, live rates and labels are off and the flat rate applies (503 `SHIPPING_UNAVAILABLE` only on label routes). |
| **Webhook authenticity** | **By default a Shippo webhook carries no signature.** Shippo offers three options, which can be combined: an IP allowlist, a self-generated token in the webhook URL (sent back as a query parameter), and HMAC. **HMAC is not self-serve:** it must be requested from Shippo and can take up to 10 business days to provision. Its header is `Shippo-Auth-Signature: t=<unix>,v1=<hex>`, where `v1` is the HMAC-SHA256 of `"<t>.<raw body>"`. **Plan:** (1) **from day one:** a long random `SHIPPO_WEBHOOK_TOKEN` in the URL, compared in constant time. The token is never logged: request logs keep the path only, as the existing error log does. (2) **Once Shippo provisions HMAC:** verify `Shippo-Auth-Signature` on the raw body (as `/api/webhooks/stripe` does). Use a constant-time comparison and a timestamp tolerance of 5 minutes either way, reject events outside it, then make HMAC mandatory. (3) **IP allowlist:** optional, at the edge or proxy, as an extra layer. |
| **Webhook payload** | **Don't trust the payload:** every event is only a hint. The processor re-fetches the tracking status or transaction from the Shippo API by its id. It applies only what the API returns, and only for a shipment we know. **Dedupe** through `shippo_webhook_events`. **Unknown objects** are acknowledged and ignored. |
| **Webhook timing** | Shippo waits **about 3 seconds** for a 2xx and **retries at most twice**. The route therefore does no Shippo calls and no business logic inline. It authenticates, inserts the inbox row, and answers 2xx. A background processor (BullMQ is planned in the brief; until then, a scheduled job such as the existing `src/jobs/*` scripts) handles `pending` rows with its own retries. Because Shippo's retries are few, a **reconciliation job** also re-fetches tracking for every shipment in `label_purchased` or `in_transit` with no update for a set time (for example 12 hours), using `last_tracking_check_at`. A missed webhook is therefore caught. |
| **Seller address** | `shop_ship_from_addresses` never appears in public DTOs, buyer order views, admin lists (city and state only), logs or email. **Return-address privacy, owner decision:** a label's return address is printed on the parcel the buyer receives. This collides with "home address never public" (rule 7). Options: (a) the seller enters a separate return address, such as a PO box, with a warning when it's a home address; (b) VoxBazaar provides a returns address; (c) show the name and city only, if the carrier allows **(verify)**. **Recommended:** (a), with a mandatory acknowledgement for home-based sellers. |
| **Buyer address** | It goes to Shippo only to rate and buy labels. It's never logged, and stored only where it is today (`orders.address`). |
| **Tenant isolation** | Every seller route loads the vendor order and shipment with `shop_id = <seller's shop>` (rule 8). The DB functions re-check ownership. Label PDFs are served only to the owning seller and to staff with `orders:read`. |
| **Logging** | Shippo errors are logged as `{event, httpStatus, shippoCode}` only, never request or response bodies (which contain addresses), in line with the redacted logging from #74 and #82. |
| **Rate limits** | Rate quotes and label routes are rate-limited per user and per IP (the `TRUSTED_PROXY_HOPS` client address, #77). This limits cost and abuse, because each live quote calls Shippo. |
| **Idempotency** | Label purchase uses an idempotency key per vendor order and rate (stored before the call). A lost response is reconciled by looking the transaction up, as Stripe transfers are, never by buying again. |

## 6. Test plan and owner setup

**Tests (all offline in CI; Shippo is never called from CI):**
- **Unit:**
  - amount-string-to-cents parsing (no float drift);
  - context hash;
  - rate-expiry rules;
  - shipment transition table;
  - the label deduction (payout ≥ 0, blocked after a transfer exists).
- **Contract, with a fake Shippo client** (as the Stripe safety suites use fakes):
  - the quote returns live options;
  - the order fails on an expired or changed quote with 409;
  - the flat fallback applies on timeout, error or no rates;
  - label purchase and void;
  - the webhook route:
    - refuses a missing or wrong URL token (constant-time comparison);
    - with HMAC enabled, refuses a bad signature, a missing header, and a timestamp outside the tolerance;
    - only stores the event and answers, with no Shippo call inline (a slow fake Shippo must not delay the 2xx);
  - the processor re-fetches, dedupes and applies transitions, and retries failed rows;
  - the reconciliation job picks up shipments with no recent update;
  - redaction: no address, token or label URL in any log line;
  - tenant isolation: seller A can't rate, buy, void or download for seller B's order (404).
- **Database (DB team, disposable PG17):**
  - 0014 constraints and triggers;
  - the new payout check;
  - function privilege review;
  - rollback.
- **Web:**
  - checkout shows per-shop service choices and falls back clearly;
  - the label flow in My Orders;
  - buyer tracking on the order page;
  - all at phone, tablet and desktop widths (the overflow test from #87 covers the new pages).
- **Opt-in Shippo TEST-mode run (manual, never in CI):** with the owner's test token in a local, git-ignored `.env`:
  - rate a synthetic US address;
  - buy a test label and confirm no charge **(verify** test-mode label behaviour**)**;
  - void it;
  - drive tracking with Shippo's test tracking numbers **(verify)**.

  The result is recorded in a dated evidence file without addresses.

**What the owner must set up:**
1. A **company Shippo account** owned by Voxlumedia (brief §14: the US entity holds platform accounts), with billing on a company payment method.
2. **API tokens:** a TEST token (`shippo_test_…`) for staging and development first. The LIVE token comes only at launch, stored in the production secret store.
3. **Carrier accounts:**
   - Decide whether to use Shippo-provided carrier accounts (USPS, UPS) or connect company accounts.
   - FedEx may require the company's own FedEx account **(verify)**.
   - Confirm all three appear in TEST mode.
4. **Webhook endpoint:** register `https://<api host>/api/webhooks/shippo?token=<secret>` for tracking and transaction events in the Shippo dashboard, per environment. Generate the token randomly (at least 32 bytes) and store it only in the secret store, as `SHIPPO_WEBHOOK_TOKEN`.
5. **Request HMAC webhook setup from Shippo.** It isn't self-serve and can take up to 10 business days, so ask early. Store the secret Shippo provides in the secret store; HMAC verification is switched on once it arrives.
6. **Optional:** if the edge or proxy supports it, configure an IP allowlist with Shippo's published webhook IP ranges.
7. **Decisions:**
   - the return-address policy (§5);
   - label cost when an order is refunded (§4, item 5);
   - whether live rates become the default for new shops;
   - label format (PDF 4×6 recommended).

## 6a. Owner decisions taken (2026-12-15)

The owner asked for "the most correct" option on each open point, so the plan's recommendations apply:
- **Return address:** (a). The seller enters a separate return address, such as a PO box. Using a home address needs an explicit acknowledgement (rule 7).
- **Label cost when an order is refunded:** the cancel and refund flows offer "void label" first. An unvoidable label is a VoxBazaar loss; no seller debt is recorded.
- **Live rates:** off by default for new shops. Each seller switches them on.
- **Label format:** PDF 4×6.
- **Who pays Shippo:** the company Shippo account. The label cost is deducted from that vendor order's payout before any transfer exists.

## 7. Dependencies and ordered PRs

**Dependencies:**
1. `main` is frozen until #84 (migrations 0008–0013) and #83 (security chain) merge. All work below starts after that.
2. Label deduction depends on real Stripe Connect transfers being activated (`PAYMENT_SAFETY_ENABLED`, Connect onboarding). Until then, labels can be built and tested with the deduction recorded but no transfer.
3. Migration 0014 is written, reviewed and applied by the DB team in their process (manifest, rollback, PG17 run).
4. Shipping tax treatment is covered by the Stripe Tax plan, not here.
5. The owner's decisions in §6 (item 7) are needed before PRs 4 and 5. The HMAC request (§6 item 5) should go in early, because it can take up to 10 business days.

**Ordered small PRs** (each with tests; money PRs with two reviewers):

| # | PR | Contents | Needs |
| --- | --- | --- | --- |
| 1 | `docs/db: 0014 shipping proposal` | Draft SQL, rollback and privilege review by the DB team (not applied) | This plan |
| 2 | `feat(api): Shippo client (server-only)` | Token and test-mode guard, typed requests, string-to-cents parsing, redacted errors, idempotency keys, fake client for tests. No routes. | — |
| 3 | `feat: seller ship-from and parcel presets` | `/api/seller/shipping` additions, address validation, private DTOs, `/studio/shipping` UI | 0014 applied, PR 2 |
| 4 | `feat: live rates at checkout (flag off)` | Quote options, stored rate quotes, `POST /api/orders` with `quoteId`, 409 handling, flat fallback, checkout UI per shop. Behind `SHIPPING_LIVE_RATES_ENABLED`. | PR 3, owner decisions |
| 5 | `feat: seller label purchase and void` | Label rates, purchase, PDF proxy, void, payout deduction through the DB function, My Orders UI. **Payments area.** | PR 3, 0014 |
| 6 | `feat(api): Shippo tracking webhook` | URL-token check, store-and-answer inbox, background processor (re-fetch, dedupe, shipment transitions, auto `shipped` and `delivered`, transfer queueing through the existing path), tracking reconciliation job | PR 5 |
| 6b | `feat(api): Shippo webhook HMAC` | `Shippo-Auth-Signature` verification with timestamp tolerance, then HMAC made mandatory | PR 6, HMAC provisioned by Shippo |
| 7 | `feat(web): buyer tracking and admin shipments` | Order page tracking, admin shipments list, finance label costs | PR 6 |
| 8 | `docs/ops: Shippo runbook and staging enablement` | TEST-mode run evidence, webhook registration, rollback (switch the flag off), monitoring | PRs 2–7 |
