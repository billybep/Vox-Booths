# VoxBazaar Frontend ↔ API Contract

## Unified checkout recovery addition

`POST /api/orders?recover=1` accepts the unchanged checkout body and `Idempotency-Key` header. It uses the same buyer/email scope, request fingerprint and advisory transaction lock as normal order creation. A matching existing order is replayed before a fresh quote is evaluated; **no matching order means no new order, payment attempt or stock reservation**. Successful responses keep `{ order, accessKey, payment }` and the existing status behavior.

Recovery without a key returns `400 CHECKOUT_RECOVERY_KEY_REQUIRED`. An unknown key or buyer scope returns `409 CHECKOUT_RECOVERY_NOT_FOUND`; a matching scoped key with different content returns `409 IDEMPOTENCY_KEY_REUSED`. Existing expiry, reconciliation, rate-limit and payment-configuration errors still apply. A missing key is never treated as permission to create an order in recovery mode.

The web exposes recovery when the fresh bag quote reports unavailable items. Buyers re-enter the original contact/address details; pickup-only buyers select that original address mode. Prices from an incomplete quote are hidden. No contact/address information or payment client secret is newly persisted. Recovery uses the same stored key and does not rotate it. Ordinary checkout continues to validate inventory before creating a new order.

`SECURE_CONTEXT_REQUIRED` is client-only: checkout submission, existing-order payment resume, Stripe.js loading and payment confirmation require HTTPS/localhost plus Web Crypto. This check precedes sensitive requests. Non-sensitive bag lifecycle identifiers use `localId`, including its HTTP LAN fallback; payment idempotency keys use `secureRandomUUID` only. Shared storage/Web Locks and the prior generation/retry guarantees remain required.

Expiry selection excludes both `reconciliationRequired` and `refundReconciliationRequired` rows. Database-team index proposals must account for both flags and the existing durable retry ordering; no migration or index is added by this change. See `CHECKOUT_UNIFIED_IMPLEMENTATION.md` for current evidence; earlier phase reports are historical.

The frontend never calls `fetch` or `localStorage` from UI components. Every screen calls `api.*` from `src/api/index.js`:

- `VITE_API_URL` set → `src/api/http.js` (real backend over HTTPS)
- `VITE_API_URL` empty → `src/api/local/index.js` (same functions, browser-persisted store; for development and design review only)

Both implementations must behave identically. When the backend changes a rule, change the local adapter in the same pull request.

## Conventions

| Topic | Rule |
| --- | --- |
| Money | Integer **cents** (`priceCents`, `totalCents`). Currency is always `USD`. The UI only formats. |
| Success body | `{ "data": … , "meta": { … } }`. List endpoints put `total` in `meta`. |
| Error body | `{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [{ "field": "zip", "message": "…" }] } }` |
| Status codes | 401 unauthenticated · 403 wrong role · 404 not found · 409 conflict (stock, status flow) · 422 validation · 429 rate limit |
| Auth | `POST /api/auth/login` returns `{ user, accessToken }` and sets an **httpOnly refresh cookie**. Access token is kept in memory only. On 401 the client calls `POST /api/auth/refresh` once and retries. |
| CORS | Allow the frontend origin with `credentials: include`. |
| Roles | `buyer`, `seller`, `admin`. Seller endpoints are scoped to the caller's own shop server-side. |

## Endpoints

### Auth
| Method | Path | Body / notes |
| --- | --- | --- |
| POST | `/api/auth/register` | `{ fullName, email, password, captchaToken? }` → `{ user, accessToken }` |
| POST | `/api/auth/login` | `{ email, password, captchaToken? }` → `{ user, accessToken }` |
| GET | `/api/auth/captcha` | Public. `{ provider: 'turnstile' \| null, siteKey }`: whether sign-in and sign-up need the security check (see *Sign-in security check* below) |
| POST | `/api/auth/refresh` | cookie → `{ accessToken }` |
| POST | `/api/auth/logout` | clears cookie |
| GET | `/api/auth/me` | → `user` `{ id, email, fullName, role, shopId }` |
| GET | `/api/auth/password-reset` | Public. `{ available }`: whether reset emails can be requested (`PASSWORD_RESET_ENABLED`) |
| POST | `/api/auth/password-reset` | `{ email, captchaToken? }` → `{ requested: true }` for every valid email (no account enumeration). Off: 503 `PASSWORD_RESET_UNAVAILABLE` before any lookup. 422 for a malformed email, 429 after 5 per 10 minutes per address; the database also caps 3 links per account per hour |

### Catalog (public)
| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/categories` | with `productCount` |
| GET | `/api/products` | query: `q, category, state, tags (comma list: personalized, made-to-order, free-shipping, pickup, on-sale, vintage, in-stock), sort (newest, price-asc, price-desc), page, limit, minPriceCents, maxPriceCents` (optional integers 0–10000000, inclusive, compared with `fromPriceCents`; 422 `VALIDATION_ERROR` on a bad value or min > max). Only published products of approved shops. |
| GET | `/api/products/:slug` | → `{ product, shop, more, similar }` |
| GET | `/api/shops` | query: `state, founding, q` |
| GET | `/api/shops/:slug` | → `{ shop, products }`. Shop exposes **city and state only**, never a street address. |

### Checkout & orders
| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/checkout/quote` | `{ items:[{productId, variant, personalization, quantity}], delivery:{[shopId]:'ship'\|'pickup'}, destination:{state, zip} }` → `{ shops:[{shopId, shop, items, delivery, pickupAvailable, flatRateCents, freeOverCents, processingDays, subtotalCents, shippingCents, taxCents, totalCents}], errors:[{productId, message}], itemsCents, shippingCents, taxCents, totalCents, taxEstimated, taxRegion }`. **The server is the only source of prices, shipping and tax.** |
| POST | `/api/orders` | `{ items, delivery, contact:{email, fullName, phone}, address:{line1, line2, city, state, zip} }` → `{ order, payment:{ clientSecret } }`. Creates one parent order + one **vendor order per shop**, a Stripe PaymentIntent, and reserves stock. Guests allowed. |
| GET | `/api/orders/:id` | buyer, guest with order token, or admin |
| GET | `/api/orders` | signed-in buyer's orders |

Order is marked paid by the **Stripe webhook** (`payment_intent.succeeded`), not by the browser. Vendor order statuses: `awaiting_shipment → shipped → delivered`, `preparing_pickup → ready_for_pickup → picked_up`, plus `cancelled`, `refunded`. `shipped` requires `carrier` + `tracking`.

### Messages
| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/messages` | `{ shopId, productId?, body, email? }` (email required for guests) |
| GET | `/api/messages/threads` | buyer sees own threads; seller sees shop threads |
| POST | `/api/messages/threads/:id` | `{ body }` |

### Seller (role `seller`, own shop only)
| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/seller/applications` | `{ shopName, fullName?, email?, password?, category?, city?, state? }` creates a **pending** shop and upgrades the user to seller. `category`, `city` and `state` are optional (quick signup, see "Quick Open Your Shop"); when sent they are validated as before (US states only) |
| GET | `/api/seller/dashboard` | `{ onboarding, today, audience, shop, verification, payouts, stats, lowStock, recentOrders, unreadThreads }` (see "My Shop Dashboard launch checklist") |
| GET/PUT | `/api/seller/shop` | booth profile; slug unique and not reserved |
| GET/POST | `/api/seller/products` | list / create |
| GET/PUT/DELETE | `/api/seller/products/:id` | `{ title, category, description, materials, priceCents, salePriceCents, madeToOrder, stock, images[], videoUrl, variants:{name, options:[{label, priceCents?}]}, personalization:{label, maxLength, required}, processingDays:[min,max], weightOz, dimensions, status }` |
| GET | `/api/seller/orders` | vendor orders incl. `buyer`, `shipTo`, `platformFeeCents`, `payoutCents` |
| PATCH | `/api/seller/orders/:id` | `{ status?, carrier?, tracking? }` (409 on invalid transition) |
| GET/PUT | `/api/seller/shipping` | `{ flatRateCents, freeOverCents, pickup, processingDays }` |
| GET | `/api/seller/payouts` | `{ status, availableCents, pendingCents, feeRate, orders, money }` (`money`: see "My Shop Dashboard Money view"). An `onboarding` status of a linked account is re-read from Stripe first (see "Stripe Accounts v2") |
| POST | `/api/seller/payouts/onboarding` | → `{ url }` Stripe-hosted onboarding link (Accounts v2 recipient, Express Dashboard) |
| GET/PUT | `/api/seller/verification` | INFORM Consumers Act details: `{ businessType, legalName, businessName, phone, addressLine1, city, state, zip, homeBased, agreement }`. Tax ID and bank details are collected by Stripe, never by VoxBazaar. |

### Admin (role `admin`; every write is written to the audit log)
| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/admin/stats` | GMV, fees, sellers, pending, live products, open reports, recent orders |
| GET | `/api/admin/sellers?status=` | includes owner, verification detail, payout status, `boothProfileMissing` (empty fields among `logo`, `cover`, `tagline`, `story`; informational, approval is not blocked) |
| PATCH | `/api/admin/sellers/:id` | `{ status: approved\|rejected\|suspended\|pending, reason }` (reason required to reject/suspend). Approving a shop that has no city and state yet answers **409 `LOCATION_REQUIRED`** |
| GET | `/api/admin/products?status=` | |
| PATCH | `/api/admin/products/:id` | `{ status: published\|removed, reason }` |
| GET | `/api/admin/orders` | |
| POST | `/api/admin/orders/:id/refunds` | `{ vendorOrderId, amountCents, reason }` (≤ refundable amount; Stripe refund) |
| GET | `/api/admin/reports` · PATCH `/api/admin/reports/:id` | `{ status: resolved\|dismissed, note }` |
| GET | `/api/admin/audit` | |

### Other
| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/reports` | `{ targetType: product\|shop, targetId, reason, details }` |
| POST | `/api/media` | multipart `file` (JPG/PNG/WebP ≤ 10 MB, MP4/WebM ≤ 100 MB) → `{ url }` on object storage/CDN |

---

## v3 additions (implemented in `apps/api`)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/auth/login`, `/register`, `/refresh`, `/logout` | Send `{ client: 'mobile' }` (and `refreshToken` for refresh/logout) to receive/use the refresh token in the body instead of a cookie |
| POST | `/api/auth/password-reset/confirm` | `{ token, password }` (token from the email, 1 hour) |
| GET | `/api/home` | `{ banner, featuredShops, featuredProducts, states }` managed in Admin → Settings |
| GET | `/api/products/:slug`, `/api/shops/:slug` | now also return `reviews`; products and shop summaries carry `ratingAvg`, `ratingCount`, `verified` |
| POST | `/api/reviews` | `{ vendorOrderId, productId, rating 1–5, body, key?, photos? }` verified purchase only, after delivered/picked up, once per item. `photos`: at most 3 URLs from `POST /api/reviews/photos` for this vendor order (see "Review photos") |
| POST | `/api/reviews/photos` | multipart `{ file, vendorOrderId, key? }` → `{ url, type, bytes }`. Same buyer and delivered checks as `/api/reviews`; JPG, PNG or WebP under 10 MB |
| GET | `/api/seller/reviews` · POST `/api/seller/reviews/:id/reply` | one public reply per review |
| — | Product `variants.options[].stock` | per-option stock; product `stock` is null when options carry stock |
| GET/PATCH | `/api/admin/reviews[/:id]` | `{ status: published\|removed }` |
| GET/PATCH | `/api/admin/users[/:id]` | `?q=&role=` · `{ status: active\|disabled, staffRole?: super_admin\|support\|moderator\|null }` |
| POST | `/api/admin/staff` | `{ email, fullName, staffRole, password }` add or promote staff |
| GET/POST/PATCH | `/api/admin/categories[/:slug]` | `{ name, image, position, active }` (food categories rejected) |
| GET | `/api/admin/finance?from=&to=` | GMV, fees, payable/pending payouts, refunds, by shop, by month |
| GET/PUT | `/api/admin/settings` | `{ platformFeeRate, foundingQuota, homeBanner, featuredShopIds, featuredProductIds, fallbackTaxRates, payoutHold, featuredSchedule }`. `featuredSchedule: [{ kind: 'shop'|'product', targetId, startsAt, endsAt }]` (ISO times, end after start, at most 90 days, at most 24 slots; field errors `featuredSchedule` and `featuredSchedule.N.kind|targetId|startsAt|endsAt`; see "Scheduled featured slots"). `payoutHold: { enabled, days }` (boolean, whole days 1–60; default `{ enabled: false, days: 14 }`); field errors `payoutHold` and `payoutHold.days` (see "New-seller payout hold") |
| POST | `/api/webhooks/stripe` | Stripe events (signature verified) |

Order responses include `vendorOrders[].reviewedProductIds`. `POST /api/orders` returns `{ order, accessKey, payment: { mode: 'stripe', clientSecret } | { mode: 'none' } }`; guests open `/orders/:id?key=<accessKey>`.


## Admin image management (additive)

Marketplace Admin replaces website images without code changes (Marketplace Admin › Site images, and the photo controls
on Categories, Listings and Sellers & verification). Files go through `POST /api/media`; these routes save the references.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/media` | Now also returns `type`, `bytes` and, for images, `width`/`height` read from the file header (additive). |
| GET | `/api/admin/site-images` | `settings:manage`. Every slot from `packages/shared/src/site-images.ts` with its `image` (or `null` = built-in default). |
| PUT | `/api/admin/site-images/:key` | `settings:manage`. `{ url, width, height, alt, variants: [{ url, width }] }`; own uploads only, `minWidth ≤ width ≤ 2400`, `alt` required where the default has one (the site logo, for example). Stored in `settings.siteImages`. |
| DELETE | `/api/admin/site-images/:key` | `settings:manage`. Back to the built-in default. The file is kept. |
| GET | `/api/site-images` | Public. `{ images: { [slotKey]: SiteImage } }` (replaced slots only); `Cache-Control: no-cache`. The store layout reads the site logo (`site.logo`) from here. |
| PUT | `/api/admin/products/:id/images` | `products:moderate`. `{ images: string[1..8], updatedAt }`; 409 `CONFLICT` if the seller changed the listing since. |
| PUT | `/api/admin/shops/:id/images` | `sellers:review`. `{ logo?, cover? }`; `''` clears one. |
| PATCH | `/api/admin/categories/:slug` | `image` is now validated: an own upload, `''`, or the current value. |
| GET | `/api/home` | Adds `images: { [slotKey]: SiteImage }` (replaced slots only; slots: `site.logo`, `home.hero`, `home.hero2`, `home.catPersonalized`, `home.sellerInvite`). `/api/home` and `/api/categories` send `Cache-Control: no-cache`. |
| GET | `/api/home` | Adds `proof: { makers, listings, states, reviewCount, averageRating \| null, reviews[] }` (`apps/api/src/lib/home-proof.ts`): approved shops, live listings, distinct states of approved shops, published reviews and their average (one decimal). `reviews`: at most 3 newest published, verified-purchase reviews of 4+ stars with at least 20 characters, on live listings of approved shops: `{ id, authorName ("First L."), rating, body (≤ 220 chars), createdAt, product { slug, title, image }, shop { slug, name } }`. |

Uploaded files are never deleted or overwritten: each upload has its own name and is served `immutable`, so a replaced
image can never be shown from a stale browser or CDN cache, and old references (orders, cached pages) keep working.

## P0 authorization and privacy rules

Paths, request fields, response DTOs, and success/error envelopes remain unchanged.

- Order and purchase-review ownership uses the authenticated buyer ID or the existing order access key. Contact email is not proof of ownership. Account order lists contain only orders bound to that account's buyer ID; guest orders remain available through their access-key links.
- Staff access to another buyer's order requires `orders:read`, including through `GET /api/orders/:id`. Staff may still access their own purchases or an order for which they possess a valid access key.
- `GET /api/admin/stats` retains its existing fields. `recentOrders` is an empty array for staff without `orders:read`; authorized support and super admins keep the existing order DTOs.
- A guest `POST /api/messages` creates a fresh thread containing only the submitted message. Supplying the same email does not retrieve or append to an existing conversation.
- New signed-in conversations are bound to the authenticated user ID using server-only `buyerUserId` metadata on the first message in the existing JSON column. Clients cannot supply this binding; it is omitted from every message response. Buyer list/reply/reuse operations check that binding. Sellers retain access only to conversations in their own shop.
- Legacy or guest conversations without an authenticated buyer binding are not exposed or assigned to an account by email. The shop's seller can still read/reply. Secure guest-history recovery or legacy account linking needs a separately approved ownership-verification flow; this patch performs no backfill.
- Product-linked messages accept only published products belonging to the selected shop (404 otherwise).


## Payment configuration safety

`POST /api/orders` returns the existing `503 PAYMENTS_NOT_CONFIGURED` error envelope before any checkout side effects when Stripe configuration is missing or incomplete. Both the server secret and webhook signing secret are required. Quote endpoints remain available. A configured checkout keeps the existing `{ order, accessKey, payment: { mode: 'stripe', clientSecret } }` DTO and remains `requires_payment` until webhook confirmation.

The existing no-charge `payment: { mode: 'none' }` DTO is available only when the server explicitly enables `ALLOW_UNPAID_TEST_ORDERS=true`, `NODE_ENV` is `development` or `test`, and both Stripe values are empty. Requests cannot enable this mode. It is unavailable in staging/production.

## Checkout safety (additive)

- **Optional `Idempotency-Key` request header** on `POST /api/orders`: 32–128 letters, digits, `-` or `_` (send a new random UUID per checkout attempt and reuse it only for retries of that attempt). A retry with the same key and the same request content returns the original `{ order, accessKey, payment }` instead of a second order and stock hold. The key is scoped to the signed-in buyer, or to the guest email. Errors: `422` (invalid key, `details[0].field = "Idempotency-Key"`), `409 IDEMPOTENCY_KEY_REUSED` (same key, different content), `409 CHECKOUT_EXPIRED` (the reservation for that key has ended; start a new checkout with a new key). Requests without the header behave as before.
- **Rate limit:** `POST /api/orders` returns `429 RATE_LIMITED` in the standard error envelope when a client address or buyer exceeds the configured limit (defaults: 30 and 10 per 10 minutes).
- **Public input routes** also return `429 RATE_LIMITED` in the standard error envelope, with a `Retry-After` header (whole seconds; exposed to allowed CORS origins). Each request counts per client address and, when signed in, per account:

  | Route | Window | Per address | Per account |
  | --- | --- | --- | --- |
  | `POST /api/messages` | 10 min | 20 | 10 |
  | `POST /api/messages/threads/:id` | 10 min | 60 | 30 |
  | `POST /api/reports` | 1 hour | 20 | 10 |
  | `POST /api/media` | 10 min | 120 | 60 |
  | `POST /api/checkout/quote` | 10 min | 120 | 60 |
- **Reservation expiry:** an unpaid Stripe checkout holds stock for `CHECKOUT_RESERVATION_MINUTES` (default 60). An operator job then cancels the PaymentIntent at Stripe and releases the stock; the order's `payment.status` becomes `failed` and its shop orders `cancelled`, the same as a Stripe cancellation. A payment that succeeded or is still processing is never released. If Stripe definitively rejects the PaymentIntent request, checkout returns `502 PAYMENT_PROVIDER_ERROR` and releases the stock at once.
- **DTO:** unchanged. Server-only checkout fields (key hash, request fingerprint, reservation expiry, release reason) are never returned.

### Checkout reliability (Phase 1.6, additive)

- `POST /api/orders/:id/payment` resumes an **existing** order. JSON body: `{ "key": "<existing order access key>" }`; a signed-in buyer who owns the order may omit `key`. Other users, including staff without the order key, receive `403 FORBIDDEN`. The normal payment-safety configuration gate and checkout rate limits apply. Success is `200` with the same `{ data: { order, accessKey, payment } }` envelope as order creation; no order or stock hold is created.
- Original `POST /api/orders` request fields and its `201` response remain unchanged. Replays and resume share one payment recovery implementation. Open verified intents return the existing `{ mode: 'stripe', clientSecret }`. A provider intent in `processing`, `succeeded`, or `requires_capture` returns `{ mode: 'stripe', status: 'processing' }` without a confirmation secret while awaiting its signed webhook. An already paid Stripe order returns `{ mode: 'stripe' }` without a secret. The public order's payment status remains webhook-authoritative; a Stripe response alone does not mark an order paid.
- Unlinked-intent creation/replay is allowed only less than 23 hours after the order's original `created_at` (with at most one minute of future clock skew tolerated). Invalid, substantially future or older creation times require reconciliation. Checkout retries, resume, and expiry all apply this bound and never reset it. A linked intent can still be retrieved by its verified ID after that window.
- `409 PAYMENT_RECONCILIATION_REQUIRED` takes priority over paid/failed/expiry presentation. `409 CHECKOUT_EXPIRED` is reserved for a definitively ended checkout with confirmed inventory release. Provider identity/amount/currency/mode mismatches also require reconciliation; they do not permit another payment confirmation.
- Expiry workers persist a two-minute claim and retry scheduling in the existing `orders.payment` JSON. Retry backoff is 1/2/5/15 minutes; payments still processing are deferred 15 minutes. Candidates are ordered by last evaluation time (original creation time for unattempted rows), with stable creation/ID ties. Malformed reservation timestamps are quarantined for review instead of breaking the candidate query. Internal claim/scheduling fields are removed from public DTOs.
- Browser recovery uses the existing order ID/access-key URL and this resume endpoint. Payment client secrets are kept in memory. New checkout keys and explicit expiry restarts require writable shared localStorage and Web Locks. Session storage may recover an existing shared key when localStorage is unavailable, but may not originate a new key. `CHECKOUT_STORAGE_UNAVAILABLE` and `CHECKOUT_BROWSER_UNSUPPORTED` are client-only errors; no order POST is sent for those failures.

Seller order mutations return `409 PAYMENT_NOT_CONFIRMED` until the parent order has `payment.status: 'paid'`. This applies to fulfillment, tracking edits, cancellation, and repeated/no-op updates. The parent and vendor order are locked together before checking payment or changing state. Authorized paid-order responses and tracking/transition validation retain their existing contract.

Replaying a seller order status keeps the existing successful order DTO and does not create another transfer operation, cancellation refund, stock release or status notification. Completion inserts a durable transfer operation atomically with the transition; replays may resume only that existing operation through the guarded recovery path described below. Previously completed legacy orders are not automatically paid.


## Durable payment safety activation and behavior

- Stripe checkout, webhooks, real-payment fulfillment and recovery require server-only `PAYMENT_SAFETY_ENABLED=true` after separate migration/grant verification; otherwise the existing error envelope returns 503 `PAYMENT_SAFETY_DISABLED`. Clients cannot enable it. Explicit local no-charge test mode remains available under its existing restrictions; legacy no-charge records cannot enable production fulfillment.
- Webhook success remains `{ data: { received: true } }` with the existing 201 response. Only signed, correctly linked, amount/currency/environment-matching events can pay an order. Duplicate receipts do not repeat financial/database effects. A failed attempt does not cancel an order or restore stock. Late success after cancellation/release is held for reconciliation, not fulfillment.
- Seller completion atomically queues a transfer operation. Repeating a completed status may resume its existing operation safely; it never creates an operation for a legacy completed order. Successful seller DTOs are unchanged. Uncertain provider outcomes may return 502 `TRANSFER_REQUIRES_RECONCILIATION` while the committed fulfillment status and operation remain available for recovery.
- Transfer keys and provider receipts are internal and are not added to public order DTOs. Existing payment JSON may contain `reconciliationRequired`, `refundReconciliationRequired`, or `stockReleasedAt` safety flags.
- Refund attempts against an existing transfer operation are blocked with 409 `REFUND_REQUIRES_RECONCILIATION` until the transfer/reversal is reconciled. Uncertain or pending provider refunds are held, not falsely recorded as successful refunds. Full refund allocation, reversals and a durable refund journal remain outside the two-table scope.


## Seller shop status and payout onboarding

Paths, request fields and success DTOs are unchanged. Two error responses are added:

- Seller routes return 403 `SHOP_NOT_ACTIVE` when the shop's status does not allow the action. All `GET /api/seller/*` reads stay available to every status.

  | Action | approved | pending | rejected | suspended |
  | --- | --- | --- | --- | --- |
  | Create, edit or delete listings (`POST`/`PUT`/`DELETE /api/seller/products…`) | yes | yes (hidden until approval) | no | no |
  | Booth profile, shipping settings, verification (`PUT /api/seller/shop`, `/shipping`, `/verification`) | yes | yes | no | no |
  | Reply to reviews and buyer messages (`POST /api/seller/reviews/:id/reply`, `POST /api/messages/threads/:id`) | yes | yes | no | no |
  | Connect payouts (`POST /api/seller/payouts/onboarding`) | yes | yes | no | no |
  | Update orders (`PATCH /api/seller/orders/:id`, including cancellation) | yes | no | no | no |
  | Receive transfers | yes | no | no | no |

  A transfer already queued for a shop that is later suspended is held (not sent or failed) and resumes if the shop is approved again.
- `POST /api/seller/payouts/onboarding` follows the same configuration rule as checkout. With both Stripe secrets set, payment safety and Connect safety separately activated, and the Connect journal/grants verified, it returns `{ url }` as before. In explicit local no-charge test mode (`NODE_ENV` development/test, `ALLOW_UNPAID_TEST_ORDERS=true`, both Stripe values empty) it returns `{ url: null }` as before. Any other configuration returns 503 `PAYMENTS_NOT_CONFIGURED` (or `PAYMENT_SAFETY_DISABLED`) and never marks the payout account active.

## Refunds and seller cancellation

Paths, request fields and success DTOs are unchanged.

- A Stripe refund (admin `POST /api/admin/orders/:id/refunds`, or seller `PATCH /api/seller/orders/:id` with `status: 'cancelled'`) is reserved under the order lock, sent to Stripe with its own idempotency key while no database transaction is open, then recorded together with its status change: `refunded` / `partially_refunded` history for admin refunds; `cancelled` plus restored stock for a seller cancellation. A seller cancellation is therefore only committed once the refund is confirmed, and stock is restored exactly once.
- One refund per order is in flight at a time. While it is, refunds, fulfilment updates and transfer queueing for that order return 409 `REFUND_IN_PROGRESS`. Admin refunds still return 422 field errors for invalid input; a refundable amount that changed under the lock returns 409 `REFUND_CONFLICT`.
- An uncertain provider outcome returns the existing 502 `REFUND_REQUIRES_RECONCILIATION` and sets `refundReconciliationRequired`; the order is not cancelled and its stock stays reserved. A definitive provider rejection returns 502 `PAYMENT_PROVIDER_ERROR`, releases the reservation and leaves the order unchanged, so the request can be retried. `bun src/jobs/recover-refunds.ts --run` (operator command, like transfer recovery) settles uncertain refunds by looking them up at Stripe; it never sends a refund again.
- The in-flight refund record (idempotency key, staff actor, reason) is server-only and never appears in order responses.
- Test-mode orders (no card charge) refund and cancel in one transaction, without calling Stripe.

## Listing stock integrity

`PUT /api/seller/products/:id` **requires** `updatedAt`: the listing's `updatedAt` exactly as this API returned it when the client loaded the listing (ISO 8601 with milliseconds, for example `2026-11-03T10:00:00.123Z`).

- Missing, or in any other format: 422 `VALIDATION_ERROR` with `details: [{ field: 'updatedAt', … }]`, and nothing is written.
- The listing changed since it was loaded (a sale lowered its stock, or another save landed first): 409 `PRODUCT_CHANGED`, and nothing is written. Reload the listing and save again.
- The version is compared inside the same `UPDATE` that writes the listing, so a save can't slip in between the check and the write.
- A successful save returns the listing with its new `updatedAt`; send that value with the next save.
- A listing removed by VoxBazaar stays removed (409 `REMOVED`), including when the removal lands while the seller is editing.
- `POST /api/seller/products` (create) does not take `updatedAt`.

Clients: the web product editor sends it from `feature/ui-ux-redesign` 7c04ba0. The mobile app sends it because it saves the loaded listing with its changes applied. The pre-redesign web editor (`apps/web/src/seller/SellerPages.jsx`, still present on this backend branch) does not send it, and its edit saves now return 422.

## Server configuration safety

The API refuses to start with unsafe configuration. Only an explicit `NODE_ENV=development` or `NODE_ENV=test` is local; any other value, or none, is treated as deployed:

- `JWT_SECRET` is required when deployed (at least 32 random characters, not a placeholder). Local environments may use the built-in development secret.
- `CORS_ORIGINS` must list exact origins. `*` and `null` are rejected everywhere because the API allows credentials. Deployed origins must use HTTPS; with no value, no cross-origin caller is allowed.
- Deployed refresh cookies must be `Secure` (default `SameSite=None`). `SameSite=None` always requires `COOKIE_SECURE=true`. Invalid values are errors, not silent fallbacks.


## Connect onboarding safety (Phase 2 remediation, disabled by default)

`POST /api/seller/payouts/onboarding` remains seller-only and returns `201 { data: { url } }`.
The seller's authenticated shop determines the account; client-supplied account/shop IDs are ignored.

Real Stripe onboarding additionally requires `CONNECT_ONBOARDING_SAFETY_ENABLED=true`, a verified Test Mode bundle,
the reviewed Connect journal schema and exact restricted-role privileges. The default is **false**; a valid Stripe
configuration alone no longer enables Connect onboarding. Explicit local no-charge simulation still returns `{ url: null }`
under its existing restrictions. Clients cannot enable either mode.

| HTTP | Error code | Client action |
| --- | --- | --- |
| 503 | `CONNECT_ONBOARDING_SAFETY_DISABLED` | Activation is pending; do not loop retries. |
| 503 | `CONNECT_ONBOARDING_SCHEMA_REQUIRED` | Database readiness requires operator verification; no account request is sent. |
| 503 | `STRIPE_TEST_CONFIGURATION_REQUIRED` | Local configuration/request initialization was refused before provider dispatch. |
| 409 | `CONNECT_SETUP_IN_PROGRESS` | Another fenced attempt owns the lease; wait and retry the same endpoint. |
| 409 | `CONNECT_RETRY_LATER` | Durable backoff is active; wait before retrying. |
| 409 | `CONNECT_RECONCILIATION_REQUIRED` | Setup is unresolved or needs operator review. Never supply a new key or replacement account ID. |
| 429 | `CONNECT_RATE_LIMITED` | Wait at least one minute. Each API instance allows 30 authenticated seller/shop requests per minute. |
| 502 | `CONNECT_ACCOUNT_UNAVAILABLE` | Platform/account status could not be verified; retry later. |
| 502 | `CONNECT_LINK_UNAVAILABLE` | The returned account link failed validation; retry setup for the same bound account. |

The existing payment/authorization/provider error envelopes remain unchanged, including `PAYMENT_PROVIDER_ERROR`.
An uncertainty response does not mean an account was not created. Retrying first searches the attested platform for
immutable shop/operation metadata. A complete search may permit replay only of the original frozen
parameters and identical stored key within 23 hours of the immutable first dispatch intent. No/incomplete/ambiguous evidence outside that
window requires operator reconciliation; a new operation/key is never an automatic fallback. A verified existing account
can still be adopted after the replay window. Provider retry prohibition and parameter-change requirements force review.

Post-claim local refusals return `409 CONNECT_RECONCILIATION_REQUIRED` and record the internal `not_sent` outcome; they do not expose transport diagnostics.

`not_sent` describes only the latest account-creation dispatch refusal; it does not erase earlier uncertain attempts.
Journal fields, keys, response hashes and provider error bodies are private and never added to this API's DTO.
Fresh single-use onboarding links always refer to the immutable established account. A declined link request does not
authorize another account creation. Multi-instance/global rate limits remain an activation dependency.
### Stripe Accounts v2 (2026-12-24)

Stripe refuses `POST /v1/accounts` for new Connect platforms, so seller accounts use Accounts v2 on the pinned
`Stripe-Version` (`2026-10-28.endive`). The API never sends `POST /v1/accounts`.

- Create: `POST /v2/core/accounts` (JSON) with `contact_email` (seller), `display_name` (shop name), `identity.country=US`,
  `dashboard=express`, `defaults.responsibilities` `fees_collector=application` and `losses_collector=application`,
  `configuration.recipient.capabilities.stripe_balance.stripe_transfers.requested=true`, metadata `shop_id` and
  `connect_operation_key`, and `defaults.profile.business_url` (the public shop page) only when `WEB_URL` is https.
  The frozen request, the stored key and the 23-hour replay rule are unchanged. Operation keys keep the journal format
  `vb-connect-test-<uuid>-account-v1` (a CHECK in migration 0012; it names the journal format, not the Stripe API).
- Recovery search: `GET /v2/core/accounts?applied_configurations[0]=recipient`, 20 per page, at most 12 pages
  (`next_page_url` is followed only on that same path). v2 lists have no creation filter; more than 240 recipient
  accounts ends in review, never in a new POST.
- Link: `POST /v2/core/account_links` with `use_case.type=account_onboarding` and the same refresh/return URLs.
- Status: `GET /v2/core/accounts/{id}?include[0]=configuration.recipient&include[1]=requirements`. `active` only when
  the recipient configuration is applied, `stripe_balance.stripe_transfers.status=active` and `stripe_balance.payouts`
  (when Stripe reports it) is `active`; otherwise `onboarding`. A read without the recipient configuration is never
  taken as a status. Seller transfers stay `POST /v1/transfers` to the `acct_` id.
- `account.updated` webhooks re-read the account the same way. `GET /api/seller/payouts` also re-reads a linked account
  whose stored status is `onboarding` (read-only, at most 12 per seller and shop per minute per instance, 4-second
  timeout); any failure keeps the stored status and the response shape is unchanged.
- A journal row written by the earlier v1 code has a v1 request and stays `409 CONNECT_RECONCILIATION_REQUIRED`. If Stripe
  refused it, Marketplace Admin can clear it (below, migration 0026); otherwise only the database owner can, after
  confirming in Stripe that no account was created.
- When Stripe refuses a request, its error type, code, parameter, message (cut to 500 characters, key-like text
  removed) and `Request-Id` are kept on the journal row (migration 0025) and shown in Marketplace Admin › Stripe
  (`GET /api/admin/stripe/connect-reviews`). They are evidence only and never decide a retry; a later link clears them.
- A setup that Stripe refused (one request, HTTP 400/401/403/404, no account seen) can be cleared by Marketplace Admin
  (`POST /api/admin/stripe/connect-reviews/:shopId/clear`, migration 0026) once Stripe shows no account for the shop. The
  row is never deleted: the old request goes to `connect_operation_clearances` and the row becomes a new never-sent
  request with a new key. A v1 row refused by Stripe is cleared the same way.

### Connect dispatch and manual review invariants

The claim timestamp is not the dispatch timestamp. An explicitly recorded never-dispatched operation may make its first account request using its original frozen parameters and key after a long preflight outage. Immediately before account POST, a committed restricted-role transaction records dispatch intent using the database clock. A crash after that boundary is uncertain even if fetch did not run. The 23-hour replay window never resets; absent or legacy telemetry cannot prove no dispatch. A review retry policy is sticky and requires separately owner-authorized recovery, including when the account is already bound. Ordinary retries cannot clear it.

## Bazaar Days (migrations 0015-0016)

Marketplace Admin schedules Bazaar Days; approved sellers claim one booth per day for their own shop until the claim
deadline and until the capacity is full. Code: `apps/api/src/routes/bazaar-days.ts`, `src/lib/bazaar-days.ts`,
`src/lib/bazaar-store.ts`. Real-database check: `docs/database/audit/tools/verify-bazaar-day-api.sh`.

Every database call runs in one transaction with `vbx.actor` / `vbx.actor_type` set (transaction-local) from the
session: `staff` for Marketplace Admin, `seller` for a seller, nothing for public reads. Row level security then shows
drafts and booth history to staff only, and a seller's withdrawn booths to that seller only. Times are ISO 8601 UTC;
`?month=YYYY-MM` means a month in America/New_York. `phase` (`upcoming` / `live` / `ended`) is derived from the clock.
A booth's `id` is its shop id (the database key is Bazaar Day + shop). No field is a money field.
Every Bazaar Day carries `description` (plain text, `''` when none; migration 0020). Admin routes add `cancelReason`
(staff-facing; `null` for days cancelled before 0020, whose reason is only in the audit log); public routes never return it.

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/bazaar-days?month=YYYY-MM` | public | Published and cancelled days starting in that month (default: this month). `meta: { month, total }` |
| GET | `/api/bazaar-days/next` | public | First published day that has not ended; 404 when none |
| GET | `/api/bazaar-days/:idOrSlug` | public | One day with `booths: [{ shopName, shopSlug, city, state, logo }]` (claimed only); drafts 404 |
| POST | `/api/bazaar-days/:id/booths` | seller | Claim a booth for the caller's own shop. Returns the booth (`MyBooth`) |
| DELETE | `/api/bazaar-days/:id/booths/mine` | seller | Withdraw the caller's own booth, before the day starts. 404 when there is none |
| GET | `/api/me/bazaar-booths` | seller | The caller's booths, claimed and withdrawn, each with a `bazaarDay` summary |
| GET | `/api/admin/bazaar-days?month=&status=` | `settings:manage` | Includes drafts; `status` filters |
| POST | `/api/admin/bazaar-days` | `settings:manage` | Creates a draft. Body below |
| GET | `/api/admin/bazaar-days/:id` | `settings:manage` | |
| PUT | `/api/admin/bazaar-days/:id` | `settings:manage` | Same body. The slug is locked once published; capacity never below the claimed booths |
| PATCH | `/api/admin/bazaar-days/:id` | `settings:manage` | `{ status: 'published' }` or `{ status: 'cancelled', reason }`. Only draft → published, draft/published → cancelled |
| GET | `/api/admin/bazaar-days/:id/booths` | `settings:manage` | Every booth with public shop info and `withdrawnAt` |
| PATCH | `/api/admin/bazaar-days/:id/booths/:boothId` | `settings:manage` | Always `409 NOT_SUPPORTED` for now (see gaps) |

Body of POST/PUT: `{ name (2–80), slug (3–60, a-z0-9 and single hyphens), theme (≤60, optional), startsAt, endsAt,
timeZone (IANA, default America/New_York), capacity (1–500), claimClosesAt (optional; empty = until the start) }`.
`description` (≤1000, optional, plain text) is stored by 0020. Create, edit, publish and cancel are written to the audit
log; the cancel reason is also stored on the day (0020), in the same update as the status. Before 0020 is applied, a
body with a non-empty `description` answers `503 BAZAAR_DETAILS_UNAVAILABLE` (an empty one saves as before) and the
cancel reason is kept in the audit log only.

Errors (claim and withdraw codes as agreed with the web on 2026-12-08):

| Status | Code | When |
| --- | --- | --- |
| 409 | `BAZAAR_FULL` | Every booth is claimed (decided under the event row lock) |
| 409 | `BOOTH_ALREADY_CLAIMED` | The shop already has a booth on that day |
| 409 | `CLAIMING_CLOSED` | After `claimClosesAt` |
| 409 | `BAZAAR_STARTED` | Withdrawing after the start |
| 409 | `BAZAAR_NOT_PUBLISHED` | The day is cancelled |
| 403 | `SHOP_NOT_APPROVED` | The caller's shop is not approved |
| 403 | `FORBIDDEN` | Not a seller (seller routes) or no `settings:manage` (admin routes) |
| 409 | `CONFLICT` | Status change not allowed, already in that status, or editing a cancelled day |
| 422 | `VALIDATION_ERROR` | Field errors, including a taken or locked `slug`, an unknown `timeZone`, `capacity` below claimed booths |
| 409 | `NOT_SUPPORTED` | Booth removal by Marketplace Admin |
| 503 | `BAZAAR_DETAILS_UNAVAILABLE` | A non-empty `description` before migration 0020 is applied |

Known gaps against the Marketplace Admin screen (#130): staff cannot remove a seller's booth (only the seller can
withdraw it), and a seller's own `withdrawnAt` is `null` because the booth history is readable by staff only. The web
follows these gaps: the booths tab offers no "Remove booth" action. A day cancelled before 0020 has no stored reason, so
its page points staff to the Audit log. A `claimClosesAt` equal to `startsAt` means "claims stay open until the start"; the form shows it as empty.

## Live store hours (migration 0017)

Each shop has a weekly schedule of when its maker is at the booth. Additive: no existing path or field changes.

Shape `StoreHours`: `{ timeZone, weekly: [{ day, opens, closes }] }`
- `timeZone`: one of `America/New_York`, `America/Chicago`, `America/Denver`, `America/Phoenix`, `America/Los_Angeles`, `America/Anchorage`, `Pacific/Honolulu`.
- `day`: 0–6, where 0 is Sunday.
- `opens` and `closes`: `"HH:MM"`, on the hour or half hour, with `closes` after `opens`.
- At most 3 slots a day, and slots on the same day do not overlap.

Derived on the backend at read time, in the shop's time zone (`StoreHoursStatus`):
- `openNow`: boolean.
- `hoursToday`: for example `"10 AM – 2 PM ET"`; `null` when the shop has no hours today.
- `opensNext`: for example `"4 PM ET"`; `null` when the shop is open now or opens no more today.

| Method | Path | Who | Body / result |
|---|---|---|---|
| GET | `/api/seller/store-hours` | seller, own shop | `StoreHours & StoreHoursStatus` |
| PUT | `/api/seller/store-hours` | seller, own shop (`shop` permission) | body `StoreHours`; 422 `details` with `field` `timeZone`, `weekly`, or `weekly.N.day` / `.opens` / `.closes`; returns `StoreHours & StoreHoursStatus`; audited |
| GET | `/api/store-hours/today` | public | up to 12 `{ shop: ShopSummary, openNow, hoursToday, opensNext }`, open shops first, then by next opening time; approved shops with hours today only |

Every shop object (`/api/shops`, `/api/shops/:slug`, `/api/seller/shop`) also carries `storeHours`, `openNow`, `hoursToday` and `opensNext`. "Open" means the shop is inside its scheduled hours. Live video is not part of this.

### Days off (store closures, no migration)

Additive. `StoreHours` also has `closures: [{ start, end, note }]`, stored in the same `shops.store_hours` jsonb (0017's check allows the key):
- `start` and `end`: `"YYYY-MM-DD"` in the shop's time zone, both included, `end` on or after `start`, at most 60 days long.
- `note`: optional text for shoppers, at most 80 characters.
- At most 12. Ones that ended before today are dropped on read and on save.
- PUT without `closures` keeps the shop's current ones (older clients never wipe them). 422 `details` fields: `closures`, `closures.N.start` / `.end` / `.note`.

`StoreHoursStatus` gains two fields, everywhere it appears (shop objects, `/api/store-hours/today` rows, `/api/me/following` rows, the seller routes and the dashboard's `today.storeHours`):
- `closedToday`: `{ note, until, backOn }` while today is a day off, otherwise `null`. Then `openNow` is false and `hoursToday` and `opensNext` are `null`, so the shop drops out of `/api/store-hours/today`. `until` is the last closed day (back-to-back closures count as one break); `backOn` is a label such as `"Mon, Dec 14"`.
- `nextClosure`: `{ start, end, note, label }` for the next days off that have not started, for example `label` `"Dec 24 – 26"`; otherwise `null`.

## Follows and reminders (migration 0018)

A signed-in member (any role) can follow an approved shop and ask to be emailed before a published Bazaar Day starts. The member is always the signed-in user; no route takes a user id. Until migration 0018 is applied, reads answer as if nothing is followed and writes answer `503 FEATURE_UNAVAILABLE`.

| Method | Path | Access | Response |
|---|---|---|---|
| GET | `/api/shops/:slug/follow` | public | `{ following, followers }`; `following` is true only for the signed-in member who follows; `followers` counts active members; 404 for a shop that is not approved |
| PUT | `/api/shops/:slug/follow` | signed in | follows (idempotent); returns `{ following: true, followers }` |
| DELETE | `/api/shops/:slug/follow` | signed in | unfollows (idempotent); returns `{ following: false, followers }` |
| GET | `/api/me/following` | signed in | up to 200 `{ shop: ShopSummary, followedAt, openNow, hoursToday, opensNext, nextBazaarDay: { slug, name, startsAt } \| null }`, newest follow first, approved shops only; `meta.total` |
| GET | `/api/bazaar-days/:idOrSlug/reminder` | signed in | `{ reminded }` |
| PUT | `/api/bazaar-days/:idOrSlug/reminder` | signed in | `{ reminded: true }`; 409 `BAZAAR_DAY_CANCELLED` or `BAZAAR_DAY_STARTED`; 404 for drafts and unknown days |
| DELETE | `/api/bazaar-days/:idOrSlug/reminder` | signed in | `{ reminded: false }` (idempotent) |
| GET | `/api/me/reminders` | signed in | up to 50 `{ id, slug, name, theme, startsAt, endsAt, timeZone, status, phase }` that have not ended, soonest first; `meta.total` |
| GET | `/api/bazaar-days/:idOrSlug/calendar.ics` | public | `text/calendar` file (RFC 5545) with a 15-minute alarm; not a JSON envelope |

Reminder emails are sent by the API itself once a minute (`REMINDERS=off` turns this off): one about 24 hours before a Bazaar Day starts (only for reminders set at least 24 hours ahead; sent until 2 hours before) and one from 15 minutes before until 30 minutes after the start. Each email names the followed makers that have a booth that day. Each reminder is claimed with a conditional update before it is sent, so several API instances never send the same email twice; a provider failure is not retried. Nothing is sent for a cancelled Bazaar Day or a disabled member.

## My Shop Dashboard launch checklist, today and audience

Additive fields on `GET /api/seller/dashboard` (no new route, no migration). All are computed by the API (`apps/api/src/lib/seller-onboarding.ts`) for the caller's own shop; the web only displays them.

- `onboarding: { steps: [{ key, done, missing? }], done, total, next }`. `key` is one of `booth` (logo, cover photo, tagline and About the Maker story all set; this step also carries `missing`, the empty fields among `logo`, `cover`, `tagline`, `story`), `verification` (`submitted` or `verified`), `payouts` (`active`), `product` (a published product with at least 3 photos), `storeHours` (at least one weekly window) and `bazaarDay` (a claimed booth at a published Bazaar Day, past or upcoming). The `bazaarDay` step is left out (`total` 5) while no published Bazaar Day takes booth claims and the shop never had a booth. `next` is the first step not done, or `null`.
- `today: { storeHours, hasStoreHours, nextBazaarDay }`. `storeHours` has the same shape as a shop's `openNow`/`hoursToday`/`opensNext` status. `nextBazaarDay` is the earliest published Bazaar Day that has not ended, `{ slug, name, startsAt, claimClosesAt, boothClaimed }`, or `null`.
- `audience: { followers, newFollowers30d, buyers, repeatBuyers }`. Followers count active members only (migration 0018); both follower fields are `null` when 0018 is not applied. `buyers` is the distinct order emails of the shop's paid, not cancelled or refunded orders; `repeatBuyers` is the number of those with more than one order.

Clients must tolerate an older API without these fields (the web falls back to its original four steps and hides the Today and audience panels).

## Your Booth: Bazaar Days

Additive field on `GET /api/shops/:slug` (no new route, no migration): `bazaarDays`, the published Bazaar Days that have not ended where the shop holds a claimed booth, soonest first, at most 4 (`apps/api/src/lib/shop-bazaar-days.ts`). Each item has the Bazaar Day summary shape `{ id, slug, name, startsAt, endsAt, timeZone, phase, status }`. It is read under the public row level security of 0015-0016 and is `[]` when those migrations are absent. The web shows a "Find us at Bazaar Days" section with Remind me and hides it when the list is empty.

## Listing photo rule (WP4)

`POST /api/seller/products` and `PUT /api/seller/products/:id` with `status: "published"` need at least 3 photos (`MIN_LISTING_PHOTOS` in `packages/shared`, rule in `apps/api/src/lib/listing-rules.ts`). With fewer, the API answers 422 with `details: [{ field: "images", message: "Add at least 3 photos to publish (you have N). You can save it as a draft for now." }]`. Drafts still need only one photo. A listing that was already published with fewer photos before this rule stays published and may be edited, but may not drop below `min(3, the photos it had)`. No migration; no existing listing is changed.

## Review photos and Verified purchase (WP8, migration 0019)

- Every review object (`/api/products/:slug`, `/api/shops/:slug`, `/api/seller/reviews`, `/api/admin/reviews`, the `POST /api/reviews` answer) carries two additive fields: `photos` (string URLs, `[]` for older reviews and before 0019) and `verifiedPurchase` (true: every review is tied to a delivered vendor order).
- A buyer uploads each photo first with `POST /api/reviews/photos` (multipart `file`, `vendorOrderId`, and `key` for a guest), then sends the URLs in `photos` with the review. The photo is stored under a name tied to the vendor order; `POST /api/reviews` refuses (422 on `photos`) more than 3 photos, duplicates, and any URL that is not this vendor order's own upload. Buyers still can't use `POST /api/media`.
- Rate limit: `POST /api/reviews/photos` 60 per 10 minutes per address, 30 per account.
- Photos are written once, with the review. Moderation removes the whole review (`status: removed`); the public routes only return published reviews.
- Before migration 0019 is applied, reviews without photos work as before; a review sent with photos gets 503 `REVIEW_PHOTOS_UNAVAILABLE`.

## My Shop Dashboard Money view (WP9)

Additive `money` on `GET /api/seller/payouts` (no new route, no migration), computed by the API
(`apps/api/src/lib/seller-money.ts`) from the caller's own paid vendor orders and their `seller_transfer_operations`.
All amounts are integer cents.

- `money.timeZone`: `America/New_York`.
- `money.weeks: [{ weekStart, orders, salesCents, feeCents, earningsCents }]`: 12 weeks, oldest first, ending with the
  current week. `weekStart` is the Monday (`YYYY-MM-DD`, ET calendar). An order counts in the week it was placed;
  cancelled and refunded orders count nowhere. `salesCents` is items plus shipping, `feeCents` the platform fee,
  `earningsCents` the seller's payout amount.
- `money.totals: { orders, salesCents, feeCents, earningsCents }`: the sum of the 12 weeks.
- `money.payouts: { paidCents, sendingCents, needsReviewCents, readyCents, inProgressCents, lastPaidAt }`: every live
  order (any age) is in exactly one bucket. By its transfer first: `succeeded` is paid (`lastPaidAt` is the latest
  `completed_at`), `pending`/`in_flight` is sending, `failed`/`needs_reconciliation` is needs review. Without a transfer:
  delivered or picked up is ready, otherwise in progress. `heldCents` is the transfers waiting for the new-seller payout
  hold (a pending transfer with `PAYOUT_HOLD`); they are not counted as sending.
- `money.hold`: `{ until }` (ISO) while the shop's new-seller payout hold runs, otherwise `null`.

## New-seller payout hold (WP5/WP10)

Marketplace Admin switches it with `payoutHold` in `PUT /api/admin/settings` (off by default). While it is on, a shop's
Stripe transfers wait until `days` days after its first paid sale (`lib/payout-hold.ts`). Nothing changes at checkout,
and a transfer is still queued when the order is delivered or picked up, with its amount and destination frozen. The
transfer worker leaves it `pending` with `last_error_code = 'PAYOUT_HOLD'`, as it does for a Connect account that is
not active yet. Transfer recovery (`bun src/jobs/recover-transfers.ts --run`, an operator command; there is no
scheduler) sends it on its first run after the hold ends. Turning the hold off releases every held transfer on the next
run. A transfer already in flight or sent is never affected. Funds are never pooled: Stripe Connect sends each transfer
(separate charges and transfers).


## Scheduled featured slots

Marketplace Admin › Settings › "Scheduled features" stores `featuredSchedule` in the settings table (no migration).
`GET /api/home` puts the slots running now (`startsAt <= now < endsAt`, earliest start first) at the front of
`featuredShops` / `featuredProducts`, followed by the standing picks (`featuredShopIds`, `featuredProductIds`, or
approved shops marked Featured plus Founding Makers) without repeats. Only approved shops and live listings appear;
an ended or not-yet-started slot changes nothing. The response shape is unchanged.

## Quick Open Your Shop

Open Your Shop asks for the shop name and, when signed out, the account (name, email, password). What the seller makes,
city and state are added later in My Shop Dashboard › Booth settings (`PATCH /api/seller/shop`). No migration: a shop
created without them stores `''` in `category`, `city` and `state`, so every field keeps its type (string) and older
clients that still send them, such as the mobile app, work unchanged. Until city and state are set:

- the launch checklist's booth step lists `location` in `missing`, and `GET /api/admin/sellers` lists it in
  `boothProfileMissing`;
- `PATCH /api/admin/sellers/:id` with `status: approved` answers 409 `LOCATION_REQUIRED`, so the shop never appears
  publicly without its city and state (buyers see city and state only, never a home address).

## Live booths, doorbell and web push (migration 0021)

All of it is off unless the API has its keys: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (video) and
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (push; `bun run src/jobs/vapid-keys.ts` prints a pair).
Without migration 0021 the reads answer "not live" and the writes answer 503 `FEATURE_UNAVAILABLE`.

| Route | Who | Answer |
| --- | --- | --- |
| `GET /api/push/config` | anyone | `{ enabled, publicKey }` |
| `PUT /api/push/subscription` | member | body `{ endpoint, keys: { p256dh, auth } }` (https endpoint); `{ subscribed: true }`; 503 `PUSH_UNAVAILABLE` without VAPID keys |
| `DELETE /api/push/subscription` | member | body `{ endpoint }`; removes only the caller's own subscription; `{ subscribed: false }` |
| `POST /api/push/test` | member | sends a test notification to the caller's devices: `{ devices, sent }` |
| `GET /api/live` | anyone | booths live now: `{ enabled, booths: [{ shop, session }] }` |
| `GET /api/shops/:slug/live` | anyone | `{ enabled, live }`, where `live` is the open session or `null` |
| `POST /api/shops/:slug/live/viewer` | member | `{ url, token, room, session }` (view-only, hidden, 2 h); 409 `NOT_LIVE`, 503 `LIVE_UNAVAILABLE` |
| `POST /api/shops/:slug/doorbell` | member | `{ rung, notified }`; 409 `OWN_SHOP`; 429 `RATE_LIMITED` with `Retry-After` (one ring per member and booth every 10 minutes) |
| `GET /api/seller/live` | approved seller | `{ enabled, canGoLive, pushEnabled, devices, session, rings: [{ at, firstName }] }` |
| `POST /api/seller/live/start` | approved seller | body `{ title }` (at most 120); `{ session, url, token, room }` (camera and microphone only, 4 h). Followers get one "live now" push per session |
| `POST /api/seller/live/heartbeat` | approved seller | `{ session }`; keeps the session open; a session with no heartbeat for 90 s counts as ended |
| `POST /api/seller/live/end` | approved seller | `{ ended }` |

Buyers see a first name only on a doorbell ring, never an email.

## Shipping with Shippo (migration 0022)

Plan: `docs/SHIPPO_INTEGRATION_PLAN.md`. Off unless the API has `SHIPPO_API_TOKEN` (outside production only a
`shippo_test_` token is accepted; a live token needs `SHIPPO_LIVE_APPROVED=true`). Until migration 0022 is applied the
setup reads as unavailable and writes answer 503 `FEATURE_UNAVAILABLE`. Every route acts on the signed-in seller's
own shop. Addresses are private: returned only to that seller and sent only to Shippo.

### Seller setup

| Route | Answer |
| --- | --- |
| `GET /api/seller/shipping/setup` | `{ available, liveRates, defaultParcelPresetId, shipFrom, returnAddress, parcelPresets, maxParcelPresets, missing }`. `missing` lists `shipFrom`, `parcelPreset` and `defaultParcelPreset` while they are absent |
| `PUT /api/seller/shipping/addresses/:kind` | `kind` is `ship-from` or `return`. Body `{ name, line1, line2?, city, state, zip, phone?, isHomeAddress?, homeAddressAcknowledged? }`. Answers the address `{ name, line1, line2, city, state, zip, phone, isHomeAddress, homeAddressAcknowledged, validated }`. A home return address needs `homeAddressAcknowledged: true` (422 otherwise). An address Shippo cannot verify answers 422 on `line1`; if Shippo is unreachable it is saved with `validated: false` |
| `DELETE /api/seller/shipping/addresses/:kind` | `{ removed }`. 409 `LIVE_RATES_ON` for the ship-from address while live rates are on |
| `POST /api/seller/shipping/presets` | Body `{ name, lengthTenthsIn, widthTenthsIn, heightTenthsIn, weightOz }` (integers: tenths of an inch and ounces). Answers the preset with its `id`. The first preset becomes the default. 409 `TOO_MANY_PRESETS` past 10 |
| `PUT /api/seller/shipping/presets/:id` | Same body; answers the preset |
| `DELETE /api/seller/shipping/presets/:id` | `{ removed }`. 409 `PRESET_IN_USE` for the default preset while live rates are on |
| `PUT /api/seller/shipping/live-rates` | Body `{ liveRates, defaultParcelPresetId? }`. Answers the setup. Turning on needs Shippo (503 `SHIPPING_UNAVAILABLE`), a ship-from address and a default preset (409 `LIVE_RATES_INCOMPLETE` with details) |

`GET /api/seller/shipping` may now include `liveRates` and `defaultParcelPresetId` beside the flat-rate fields, and
`PUT /api/seller/shipping` keeps them unchanged.

### Live rates at checkout

Additive fields; a client that ignores them keeps the flat rate behaviour.

- `POST /api/checkout/quote` also accepts `destination.line1`, `destination.line2`, `destination.city` and
  `shipping: { [shopId]: { quoteId } }`. Each shop in the answer adds `liveRates`, `shippingMethod`
  (`flat` | `live` | `pickup`), `shippingOptions: [{ quoteId, carrier, service, amountCents, estimatedDays, expiresAt }]`
  and `selectedQuoteId`. Options appear only when the shop switched live rates on, the shop ships and its flat rules
  would charge (free shipping wins), Shippo is configured and the destination is a full US street address. The
  selected option (the requested `quoteId` when offered, otherwise the cheapest) is that shop's `shippingCents`. Any
  Shippo error, timeout or missing setup falls back to the flat rate. Quotes last 20 minutes.
- `POST /api/orders` accepts the same `shipping` map. Only quote ids are read; the amount is the stored quote's.
  409 `SHIPPING_RATE_EXPIRED` (expired or already used) or 409 `SHIPPING_RATE_CHANGED` (the bag, the address or the
  shop no longer matches the quote), each with `details: [{ field: shopId, message }]`. The client asks for a new quote
  and lets the buyer review it. A vendor order that used a live rate records `shipping_method = 'live'` and its quote.

### Shipping labels

VoxBooths' own Shippo account pays for labels. The cost is recorded on the vendor order and **deducted from the seller
transfer**: the transfer sends `payoutCents - labelCostCents` (no transfer when that is 0). A label can't be bought or
voided once the transfer is queued. All routes need the shop owner (shop status allowing fulfillment) and 503
`SHIPPING_UNAVAILABLE` without Shippo.

| Route | Answer |
| --- | --- |
| `POST /api/seller/orders/:id/label-rates` | Body `{ parcelPresetId }` or `{ parcel: { lengthTenthsIn, widthTenthsIn, heightTenthsIn, weightOz } }`. Answers `{ buyerPaidShippingCents, payoutCents, labelCostCents, availableCents, rates: [{ rateId, carrier, service, amountCents, estimatedDays, expiresAt, affordable, payoutAfterLabelCents }] }`. Rates last 20 minutes. 409 `ORDER_NOT_AWAITING_SHIPMENT`, `PAYMENT_NOT_CONFIRMED`, `PAYOUT_ALREADY_SENT`, `LABEL_EXISTS`, `SHIP_FROM_REQUIRED`; 502 `SHIPPING_PROVIDER_ERROR` |
| `POST /api/seller/orders/:id/labels` | Body `{ rateId, parcelPresetId \| parcel }` (the same package as the rates). Answers the shipment `{ id, status, carrier, service, trackingNumber, trackingUrl, labelCostCents, purchasedAt, voidedAt }`. The cost is the stored rate's, never the client's. 409 `LABEL_RATE_EXPIRED`, `LABEL_EXCEEDS_PAYOUT`, `LABEL_EXISTS` and the rate errors above; 502 `LABEL_PURCHASE_FAILED` (nothing recorded; a label Shippo sold that can't be recorded is voided again) |
| `GET /api/seller/shipments/:id/label` | The label PDF (`application/pdf`, `Cache-Control: no-store`), streamed through the API. 409 `LABEL_VOIDED` |
| `POST /api/seller/shipments/:id/void` | Answers the shipment: `voided` (cost back in the payout), or `void_requested` while the carrier decides. 409 `LABEL_NOT_VOIDABLE`, `LABEL_VOID_REFUSED`, `PAYOUT_ALREADY_SENT` |

Additive fields: `GET /api/seller/orders` adds `shipment` (the label that isn't voided, or null) and `labelCostCents`;
`GET /api/seller/payouts` adds `labelCostCents` to each order, `money.weeks[].labelCents` and `money.totals.labelCents`
(earnings and payout buckets are after labels; `availableCents` and `pendingCents` too); `GET /api/admin/finance` adds
`labelCostsCents` (payable and pending are after labels).

### Tracking

Carrier updates reach VoxBooths two ways: Shippo's webhook and a reconcile job that re-checks labels with no update for
6 hours (up to 60 days after purchase). Both re-fetch the label from Shippo and apply it with `apply_tracking_status`
(0022): the first `in_transit` or `delivered` moves the vendor order to `shipped` (the buyer gets the shipped email),
and `delivered` moves it to `delivered`, which queues the seller transfer. Runbook: `docs/SHIPPO_RUNBOOK.md`.

| Route | Answer |
| --- | --- |
| `POST /api/webhooks/shippo?token=…` | Shippo only. 404 without `SHIPPO_WEBHOOK_TOKEN`; 401 on a wrong token (compared in constant time). Stores the event type and object id (no payload) once per reported state and answers `{ received: true, stored }`; `stored: false` for a repeat, an event type it doesn't use, or before 0022 |
| `GET /api/admin/shipments?status=&q=` | `orders:read`. `{ available, shipments: [{ id, vendorOrderId, orderId, shop: { id, name }, status, statusSource, carrierStatus, carrier, service, trackingNumber, trackingUrl, labelCostCents, purchasedAt, updatedAt, lastCheckedAt }], inbox: { pending, failed, gaveUp } }`, newest change first, at most 200. `status` is one of `label_purchased`, `in_transit`, `delivered`, `returned`, `failure`, `void_requested`, `voided` (else 422); `q` matches the tracking or order number. Before 0022: `available: false` and empty lists |

Additive field: `GET /api/orders/:id` (and the order in `GET /api/orders`) adds `shipment` to each vendor order:
`{ carrier, service, trackingNumber, trackingUrl, status, estimatedDelivery }` for the label that isn't voided, or
null (no label, pickup, or before 0022). `estimatedDelivery` is null for now.

## Seller plan (Starter / Premium Booth)

Premium Booth is $19.99/month through Stripe Billing (test mode only; schema 0023). The price lives in Stripe
(`STRIPE_PREMIUM_PRICE_ID`) and the API refuses checkout unless that price is USD 1999 cents, monthly. Status comes only
from Stripe webhooks (`customer.subscription.*`, `checkout.session.completed` in subscription mode), re-fetched from Stripe.

| Route | Notes |
| --- | --- |
| `GET /api/seller/subscription` | `{ available, plan: 'starter'\|'premium'\|null, chosen, status, priceCents, interval, currentPeriodEnd, cancelAtPeriodEnd, canManage }`. Before 0023 or without Stripe: `available: false` |
| `POST /api/seller/subscription/starter` | Records the free plan. 409 `SUBSCRIPTION_ACTIVE` while Premium is live |
| `POST /api/seller/subscription/checkout` | `{ url }` of a Stripe Checkout session. 503 `SUBSCRIPTIONS_UNAVAILABLE`, `SUBSCRIPTION_PRICE_MISMATCH`; 409 `SUBSCRIPTION_EXISTS` |
| `POST /api/seller/subscription/portal` | `{ url }` of the Stripe billing portal. 409 `NO_BILLING_ACCOUNT` |

## Sales tax with Stripe Tax (flag) and wallets

`POST /api/checkout/quote` and `POST /api/orders` keep the same fields. The quote adds `taxSource: 'stripe' | 'rates'`.
With `STRIPE_TAX_ENABLED=1` and Stripe test mode configured, the API asks Stripe Tax for each shop (one Tax Calculation
per vendor order, integer cents, tax exclusive, US address with ZIP). If any shop's answer is missing or odd, or Stripe
fails or times out, the whole quote uses the per-state rates as before (`taxSource: 'rates'`). A Stripe-taxed order keeps
`payment.taxSource` and `payment.taxCalculationIds` (per shop) for later tax reporting.

Apple Pay and Google Pay are card wallets: the card-only PaymentIntent accepts them and the Payment Element shows them
(`wallets: auto`) on supported browsers once the storefront domain is registered with Stripe:
`bun run stripe:wallet-domain <domain>` in `apps/api` (test mode only; prints the Apple Pay and Google Pay status).

## Marketplace Admin › Stripe check

| Route | Notes |
| --- | --- |
| `GET /api/admin/stripe/status` | `settings:manage`. `{ mode: 'test'\|'not_ready', accountId, accountName, checkedWithStripe, ready, checks: [{ key, label, ok, detail }] }`. Never returns a key, only its kind (test, live, missing). Asks Stripe (GET only: account, Connect, Premium price, Stripe Tax settings, wallet domains; the account answer also gives the checks `platformProfile` (public name, https website, support contact) and `branding` (icon or logo, brand color), which never gate `ready`) only when the test configuration is verified and `PAYMENT_SAFETY_ENABLED=true`. `ready` needs test keys, the expected `acct_` id to match the key's account, and Connect |
| `GET /api/admin/stripe/connect-reviews` | `settings:manage`. Seller payout setups (Connect journal) that stopped and need a person, newest first, at most 100: `{ available, errorDetails, clearAvailable, reviews: [{ shopId, shopName, shopSlug, state, retryPolicy, reason, lastErrorCode, providerHttpStatus, attempts, firstAttemptAt, updatedAt, nextAttemptAt, accountId, providerError: { type, code, param, message, requestId } \| null, clearable, clearBlocked }] }`. `reason` is plain English for the journal code. `providerError` is what Stripe said when it refused the request (its error type, code, parameter, message cut to 500 characters with key-like text removed, and the `Request-Id`); it is filled once migration 0025 is applied (`errorDetails: true`). Read only: Stripe is not contacted, and the frozen request (with the seller's email) is never returned. `available: false` when the journal table does not exist. `clearable` says whether the setup may be cleared (below) and `clearBlocked` why not; `clearAvailable` is true once migration 0026 is applied. |
| `POST /api/admin/stripe/connect-reviews/:shopId/clear` | `settings:manage`. Body `{ reason? }` (at most 300 characters). Clears a setup that Stripe refused, so the seller can start payout setup again: only one whose single request Stripe answered with HTTP 400, 401, 403 or 404, where no account id was seen and the shop has no Stripe account. The API first reads the connected accounts at Stripe (`GET /v1/account` for the platform, then the Accounts v2 recipient list) and clears only when none carries the shop's id or the setup's key; the database function `rearm_connect_operation` (migration 0026) checks the rule again under lock, keeps the old request as a clearance record and turns the journal row into a fresh, never-sent request with a new key. Returns `{ shopId, cleared: true }`. Errors: `409 CONNECT_CLEAR_NOT_ALLOWED` (not clearable, or changed meanwhile), `409 CONNECT_CLEAR_ACCOUNT_FOUND` (Stripe has an account for the shop), `502 CONNECT_CLEAR_CHECK_FAILED` (Stripe could not be read completely), `503 CONNECT_CLEAR_SCHEMA_REQUIRED` (0026 not applied), `503` payment or Connect safety off, `422` reason. Written to the audit log. |

## Smarter search

`GET /api/products?q=` keeps its fields. With `q`:
- no `sort` means `relevance` (title matches first, then tags, shop name, description); `sort=relevance` asks for it explicitly;
- when the words match nothing, the API retries once with the closest words from live listings (typo tolerance) and
  returns those results with `meta.didYouMean: "corrected words"`; otherwise `meta.didYouMean` is `null`.

| Route | Notes |
| --- | --- |
| `GET /api/search/suggest?q=` | Public. Under 2 characters: empty lists. `{ query, products: [{ slug, title, image, fromPriceCents, shopName }] (≤5), shops: [{ slug, name, city, state, logo }] (≤3), categories: [{ slug, name }] (≤3) }` |

## Sales insights

Additive `insights` on `GET /api/seller/dashboard` (own shop only) and `GET /api/admin/stats` (`stats:read`), from paid
vendor orders that were not cancelled or refunded; integer cents:
`{ weekly: [{ weekStart (Monday, UTC), orders, salesCents }] (8 weeks), last30: { orders, salesCents }, prev30: { … },
averageOrderCents | null, topProducts: [{ productId, slug, title, units, salesCents }] (≤5, last 30 days) }`.
The admin version adds `topShops: [{ shopId, name, orders, salesCents }]` (≤5, last 30 days).

## Chargebacks (seller disputes, migration 0024)

Stripe Connect with separate charges and transfers: a buyer's chargeback is taken from the platform balance. The API records each shop order's share (`apps/api/src/lib/disputes.ts`, `routes/disputes.ts`) and holds that shop's transfers while a dispute is `open` or `lost` (transfer `last_error_code` `DISPUTE_HOLD`, amount frozen, sent by transfer recovery once resolved). Nothing here moves money; staff reverse the seller's transfer in the Stripe Dashboard and record it.

- Stripe webhook: `charge.dispute.created|updated|closed|funds_withdrawn|funds_reinstated` (platform events only). Before 0024 the webhook answers 503 `DISPUTES_UNAVAILABLE` so Stripe retries.
- `GET /api/admin/disputes?status=open|won|lost|recovered|written_off` (orders:read) → `{ available, disputes: [{ id, stripeDisputeId, orderId, vendorOrderId, shop {id, name}, amountCents, transferredCents, recoveryCents, reason, status, note, resolvedBy, resolvedAt, createdAt, updatedAt }], totals { toRecoverCents, open, lost } }`. Newest 200.
- `PATCH /api/admin/disputes/:id` (orders:refund) `{ status: 'recovered' | 'written_off', note }` → the dispute. Only from `lost` (409 `INVALID_TRANSITION`); `written_off` needs a note (422); 503 before 0024.
- `GET /api/seller/disputes` (seller) → `{ available, payoutsHeld, disputes: [{ id, vendorOrderId, amountCents, recoveryCents, reason, status, createdAt }] }`. The shop's own rows only; no Stripe ids or staff notes.
- `recoveryCents` = least(share, amount already transferred to the seller). All amounts are integer cents.

## Sign-in security check (Cloudflare Turnstile, off by default)

- Turned on in the API only, by setting both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (one without the other refuses to start). The web pages ask `GET /api/auth/captcha` and show the widget only when `provider` is `turnstile`. Setup: `docs/CAPTCHA_SETUP.md`.
- When on, `POST /api/auth/login` and `POST /api/auth/register` need `captchaToken` (the widget's token). A missing, expired, reused or forged token: **422** `CAPTCHA_FAILED`, `details: [{ field: 'captchaToken' }]`, checked after the per-IP limit and before any account lookup. Tokens are single use, so clients get a new one after every failed attempt.
- If Cloudflare cannot be reached (timeout, 5xx) or the secret is wrong, sign-in stays open and the API logs `captcha_unavailable` / `captcha_misconfigured`; the per-IP limit and per-account lockout still apply.
- Mobile: when the check is on, the Expo app must send `captchaToken` too (Turnstile works in a WebView). Keep it off until the app does.
