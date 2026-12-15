import { isEmail, isZip, US_STATES, formatCents, COMPLETED_VENDOR_STATUSES, can } from '@voxbazaar/shared'
import { Router, fail, invalid, notFound, json, corsHeaders, type Ctx } from '../lib/http'
import { sql, uid, audit, getSettings, type Tx } from '../lib/db'
import { currentUser, requireUser } from '../lib/auth'
import { buildQuote } from '../lib/quote'
import { env } from '../lib/env'
import { sendMail, mailLayout, storeFile } from '../lib/services'
import { checkoutPaymentMode } from '../lib/payment-policy'
import { CARD_PAYMENT_PROFILE } from '../lib/stripe-payment-profile'
import { assertShopAccess } from '../lib/shop-policy'
import { adjustStock } from '../lib/inventory'
import { createRateLimiter } from '../lib/rate-limit'
import { limitPublicRoute } from '../lib/public-limits'
import {
  INTERNAL_PAYMENT_KEYS, advisoryLockId, checkoutFingerprint, checkoutIdempotencyKey, checkoutKeyHash,
  resumeCheckoutPayment, reservationMinutes,
} from '../lib/checkout-safety'
import { toReview } from './catalog'
import { mediaRules } from './site-images'
import { MEDIA_TYPES, detectMediaType } from '../lib/media-check'
import { REVIEW_PHOTO_TYPES, parseReviewPhotos, reviewPhotoKey } from '../lib/review-photos'
import { mail } from '../lib/mail-templates'
import { readStripeTaxFlag, stripeTaxFor, type StripeTaxDeps } from '../lib/stripe-tax'
import { checkChosenRates, liveRatesFor, type LiveRateDeps } from '../lib/live-rates'

// Live carrier rates (lib/live-rates.ts). Built once; without SHIPPO_API_TOKEN the client is null and every shop keeps
// its flat rate. Checkout uses a shorter Shippo timeout so a slow carrier answer falls back to the flat rate quickly.
let liveDepsCache: Promise<LiveRateDeps> | null = null
export const liveRateDeps = (): Promise<LiveRateDeps> => (liveDepsCache ??= (async () => {
  const [{ createShippingStore }, shippo] = await Promise.all([import('../lib/shipping-store'), import('../lib/shippo')])
  const config = shippo.readShippo()
  return { store: createShippingStore(sql as any), shippo: config ? shippo.createShippoClient(config, { timeoutMs: 4000 }) : null,
    newId: uid, now: () => new Date(), log: (e) => console.error(JSON.stringify(e)) }
})())

// Stripe Tax (lib/stripe-tax.ts): off unless STRIPE_TAX_ENABLED=1 and Stripe test mode is configured.
let taxDepsCache: Promise<StripeTaxDeps> | null = null
export const stripeTaxDeps = (): Promise<StripeTaxDeps> => (taxDepsCache ??= (async () => {
  const { stripe, stripeEnabled } = await import('../lib/services')
  return { enabled: readStripeTaxFlag(), stripe: stripeEnabled() ? (stripe as any) : null, log: (e) => console.error(JSON.stringify(e)) }
})())
const taxShops = (shops: { shopId: string; subtotalCents: number; shippingCents: number }[]) => shops.map(({ shopId, subtotalCents, shippingCents }) => ({ shopId, subtotalCents, shippingCents }))

const RATE_MESSAGES: Record<string, string> = {
  SHIPPING_RATE_EXPIRED: 'A shipping rate you chose has expired. Please review the new rates and place your order again.',
  SHIPPING_RATE_CHANGED: 'Shipping rates changed because your bag or address changed. Please review the new rates and place your order again.',
}
/** Maps a stale chosen rate (lib/live-rates.ts) or the 0022 quote trigger to a 409 the checkout re-quotes on. */
function rateConflict(e: any): never | void {
  const code = e?.rateCode ?? (/VBX_RATE_QUOTE_(USED|EXPIRED)/.test(String(e?.message)) ? 'SHIPPING_RATE_EXPIRED' : /VBX_RATE_QUOTE_(MISMATCH|AMOUNT)/.test(String(e?.message)) ? 'SHIPPING_RATE_CHANGED' : null)
  if (code) fail(409, code, RATE_MESSAGES[code]!, (e.shops ?? []).map((shopId: string) => ({ field: shopId, message: RATE_MESSAGES[code]! })))
}

export const toVendorOrder = (v: any, shop?: any) => ({
  id: v.id, orderId: v.order_id, shopId: v.shop_id, shop: shop || v.shop_json || null, items: v.items, delivery: v.delivery, processingDays: v.processing_days,
  subtotalCents: v.subtotal_cents, shippingCents: v.shipping_cents, taxCents: v.tax_cents, platformFeeCents: v.platform_fee_cents, payoutCents: v.payout_cents,
  status: v.status, carrier: v.carrier, tracking: v.tracking, history: v.history, createdAt: v.created_at,
})

export async function loadOrder(id: string, tx: Tx = sql) {
  const [o] = await tx`select * from orders where id = ${id}`
  if (!o) return null
  const vos = await tx`select vo.*, json_build_object('id', s.id, 'slug', s.slug, 'name', s.name, 'city', s.city, 'state', s.state, 'logo', s.logo) as shop_json
    from vendor_orders vo join shops s on s.id = vo.shop_id where vo.order_id = ${id} order by vo.id`
  const refunds = await tx`select * from refunds where order_id = ${id} order by created_at`
  const reviews = await tx`select vendor_order_id, product_id from reviews where vendor_order_id in (select id from vendor_orders where order_id = ${id})`
  // Shipping labels (migration 0022): the buyer sees the carrier, service, tracking and status, never the label or its
  // cost. Checked with to_regclass first, so an order read inside a transaction never fails before 0022 is applied.
  const [{ labels }] = await tx`select to_regclass('shipments') is not null as labels`
  const shipments = labels ? await tx`select vendor_order_id, carrier, service_name, service_token, tracking_number, tracking_url, status from shipments
    where vendor_order_id in (select id from vendor_orders where order_id = ${id}) and status not in ('voided', 'void_requested')` : []
  const shipmentOf = (voId: string) => { const s = shipments.find((x: any) => x.vendor_order_id === voId)
    return s ? { carrier: s.carrier, service: s.service_name || s.service_token, trackingNumber: s.tracking_number, trackingUrl: s.tracking_url || null, status: s.status, estimatedDelivery: null } : null }
  return {
    id: o.id, createdAt: o.created_at, buyerId: o.buyer_id, email: o.email, contact: o.contact, address: o.address, currency: 'USD',
    itemsCents: o.items_cents, shippingCents: o.shipping_cents, taxCents: o.tax_cents, totalCents: o.total_cents, payment: publicPayment(o.payment),
    refunds: refunds.map((r: any) => ({ id: r.id, vendorOrderId: r.vendor_order_id, amountCents: r.amount_cents, reason: r.reason, at: r.created_at })),
    vendorOrders: vos.map((v: any) => ({ ...toVendorOrder(v), shipment: shipmentOf(v.id), reviewedProductIds: reviews.filter((x: any) => x.vendor_order_id === v.id).map((x: any) => x.product_id) })),
    _accessKey: o.access_key,
  }
}
const strip = (o: any) => { const { _accessKey, ...rest } = o; return rest }
// An in-flight refund (lib/refunds.ts) holds its idempotency key, reason and staff actor, and checkout keeps its key
// hash, request fingerprint and reservation expiry (lib/checkout-safety.ts); none of it is for clients.
const publicPayment = (p: any) => {
  if (!p || typeof p !== 'object') return p
  const rest = { ...p }
  for (const key of INTERNAL_PAYMENT_KEYS) delete rest[key]
  return rest
}

// POST /api/orders limits per client address and per buyer (account or guest email), each per 10 minutes.
const checkoutLimits = createRateLimiter({ windowMs: 10 * 60_000 })
function limitCheckout(ip: string, identity: string | null) {
  const ipAllowed = checkoutLimits.hit('ip:' + ip, env.checkoutRateLimitPerIp ?? 30)
  const identityAllowed = identity === null || checkoutLimits.hit('id:' + identity, env.checkoutRateLimitPerIdentity ?? 10)
  if (!ipAllowed || !identityAllowed) fail(429, 'RATE_LIMITED', 'Too many checkout attempts. Please wait a few minutes and try again.')
}
/** Answers a repeated checkout (same key and content) with the original order. It never creates a second order. */
async function replayCheckout(id: string) {
  const order = await loadOrder(id)
  if (!order) return notFound('Order')
  const payment = order.payment?.provider === 'stripe' ? await resumeCheckoutPayment(id) : { mode: 'none' }
  const fresh = (await loadOrder(id))!
  return { order: strip(fresh), accessKey: fresh._accessKey, payment }
}

export { adjustStock } from '../lib/inventory'

export async function notifyPaid(orderId: string) {
  const o = await loadOrder(orderId)
  if (!o) return
  sendMail(o.email, ...mail.orderConfirmed({ id: o.id, accessKey: o._accessKey, totalCents: o.totalCents, makers: o.vendorOrders.length }))
  for (const v of o.vendorOrders) {
    const [owner] = await sql`select u.email from shops s join users u on u.id = s.owner_id where s.id = ${v.shopId}`
    if (owner) sendMail(owner.email, ...mail.newOrder(v.id, v.items, v.payoutCents))
  }
}

async function canSeeOrder(ctx: Ctx, o: any) {
  const u = await currentUser(ctx)
  if (can(u, 'orders:read')) return true
  if (o.buyerId && u?.id === o.buyerId) return true
  return !!ctx.query.get('key') && ctx.query.get('key') === o._accessKey
}

export function orderRoutes(r: Router) {
  r.post('/api/checkout/quote', async (ctx) => {
    limitPublicRoute(ctx, 'quote', (await currentUser(ctx))?.id ?? null)
    const b = ctx.body || {}
    // Only these fields reach the calculation; the client never sends shipping amounts.
    const input = { items: b.items, destination: { state: b.destination?.state, zip: b.destination?.zip }, delivery: b.delivery }
    const base = await buildQuote(input)
    const live = await liveRatesFor(base.shops, b.destination || {}, b.shipping || {}, await liveRateDeps())
    const shippingOverrides = Object.fromEntries(Object.entries(live.selected).map(([k, o]) => [k, o.amountCents]))
    let quote = Object.keys(live.selected).length ? await buildQuote(input, sql, shippingOverrides) : base
    const tax = await stripeTaxFor(taxShops(quote.shops), input.destination, await stripeTaxDeps())
    if (tax.source === 'stripe') quote = await buildQuote(input, sql, shippingOverrides, tax.taxCents)
    return { ...quote, shops: quote.shops.map((s) => ({ ...s, shippingOptions: live.options[s.shopId] ?? [], selectedQuoteId: s.shippingMethod === 'live' ? live.selected[s.shopId]?.quoteId ?? null : null })) }
  })

  r.post('/api/orders', async (ctx) => {
    const paymentMode = checkoutPaymentMode()
    const { items = [], contact = {}, address = {}, delivery = {} } = ctx.body || {}
    const user = await currentUser(ctx)
    const details: any[] = []
    const email = String(contact.email || user?.email || '').trim().toLowerCase()
    limitCheckout(ctx.ip, user ? 'user:' + user.id : isEmail(email) ? 'email:' + email : null)
    const idempotencyKey = checkoutIdempotencyKey(ctx.req.headers.get('idempotency-key'))
    const keyHash = idempotencyKey ? checkoutKeyHash(user, email, idempotencyKey) : null
    const fingerprint = idempotencyKey ? checkoutFingerprint(ctx.body, email) : null
    // Recovery is scoped exactly like checkout and uses the same fingerprint. It can never reserve new stock.
    const recoveryOnly = ctx.query.get('recover') === '1'
    if (recoveryOnly && !idempotencyKey) fail(400, 'CHECKOUT_RECOVERY_KEY_REQUIRED', 'The original checkout key is required to recover an order.')
    if (!isEmail(email)) details.push({ field: 'email', message: 'Enter a valid email address' })
    if (!String(contact.fullName || '').trim()) details.push({ field: 'fullName', message: 'Enter your full name' })
    const settings = await getSettings()

    const result = await sql.begin(async (tx) => {
      if (keyHash) {
        // Serializes concurrent requests with one key, so a double submit creates one order and one stock hold.
        await tx`select pg_advisory_xact_lock(${advisoryLockId(keyHash)}::bigint)`
        const [prior] = await tx`select id, payment from orders where payment->>'checkoutKeyHash' = ${keyHash} limit 1`
        if (prior) {
          if (prior.payment?.checkoutFingerprint !== fingerprint) fail(409, 'IDEMPOTENCY_KEY_REUSED', 'This checkout key was already used for a different order.')
          return { id: prior.id as string, total: 0, paid: false, replay: true }
        }
      }
      if (recoveryOnly) fail(409, 'CHECKOUT_RECOVERY_NOT_FOUND', 'No matching checkout was found. Use the original bag and contact details, or review your bag.')
      let quote = await buildQuote({ items, destination: { state: address.state, zip: address.zip }, delivery }, tx)
      // A chosen live rate is re-checked against the stored quote; its stored amount replaces the flat rate.
      let chosen: Record<string, { quoteId: string; amountCents: number }> = {}
      try { chosen = await checkChosenRates(quote.shops, address, (ctx.body || {}).shipping || {}, await liveRateDeps()) } catch (e) { rateConflict(e); throw e }
      if (Object.keys(chosen).length) quote = await buildQuote({ items, destination: { state: address.state, zip: address.zip }, delivery }, tx, Object.fromEntries(Object.entries(chosen).map(([k, c]) => [k, c.amountCents])))
      // Stripe Tax on the final amounts and full address; any failure keeps the state rates (lib/stripe-tax.ts).
      const tax = await stripeTaxFor(taxShops(quote.shops), { line1: address.line1, city: address.city, state: address.state, zip: address.zip }, await stripeTaxDeps())
      if (tax.source === 'stripe') quote = await buildQuote({ items, destination: { state: address.state, zip: address.zip }, delivery }, tx, Object.fromEntries(Object.entries(chosen).map(([k, c]) => [k, c.amountCents])), tax.taxCents)
      if (!quote.shops.length && !quote.errors.length) details.push({ field: 'items', message: 'Your bag is empty' })
      const needsAddress = quote.shops.some((s) => s.delivery === 'ship')
      if (needsAddress) {
        if (!String(address.line1 || '').trim()) details.push({ field: 'line1', message: 'Enter your street address' })
        if (!String(address.city || '').trim()) details.push({ field: 'city', message: 'Enter your city' })
      }
      if (!US_STATES[address.state]) details.push({ field: 'state', message: 'Select a state' })
      if (!isZip(address.zip)) details.push({ field: 'zip', message: 'Enter a valid ZIP code' })
      if (quote.errors.length) fail(409, 'CONFLICT', quote.errors[0].message, quote.errors.map((e) => ({ field: e.productId, message: e.message })))
      if (details.length) invalid(details)

      const id = 'VB-' + Date.now().toString(36).toUpperCase().slice(-6) + Math.random().toString(36).slice(2, 4).toUpperCase()
      const paid = paymentMode === 'none'
      const idempotency = { ...(keyHash ? { checkoutKeyHash: keyHash, checkoutFingerprint: fingerprint } : {}), ...(quote.taxSource === 'stripe' ? { taxSource: 'stripe', taxCalculationIds: tax.calculationIds } : {}) }
      const payment = paid ? { status: 'paid', provider: 'none', paidAt: new Date().toISOString(), ...idempotency }
        : { status: 'requires_payment', provider: 'stripe', paymentRequestProfile: CARD_PAYMENT_PROFILE, reservationExpiresAt: new Date(Date.now() + reservationMinutes() * 60_000).toISOString(), ...idempotency }
      const addr = needsAddress
        ? { line1: String(address.line1).trim(), line2: String(address.line2 || '').trim(), city: String(address.city).trim(), state: address.state, zip: String(address.zip).trim() }
        : { state: address.state, zip: String(address.zip).trim() }
      await tx`insert into orders (id, buyer_id, email, access_key, contact, address, items_cents, shipping_cents, tax_cents, total_cents, payment)
        values (${id}, ${user?.id || null}, ${email}, ${crypto.randomUUID()}, ${{ fullName: String(contact.fullName).trim(), phone: String(contact.phone || '').trim() }},
          ${addr}, ${quote.itemsCents}, ${quote.shippingCents}, ${quote.taxCents}, ${quote.totalCents}, ${payment})`
      // Lock/update every product in global ID order before vendor insertion triggers acquire
      // product FK KEY SHARE locks. Taking FOR UPDATE after those locks deadlocks competing carts.
      await adjustStock(tx, quote.shops.flatMap((g) => g.items), -1)
      let n = 0
      for (const g of quote.shops) {
        const fee = Math.round(g.subtotalCents * settings.platformFeeRate)
        const status = g.delivery === 'pickup' ? 'preparing_pickup' : 'awaiting_shipment'
        const voId = `${id}-${++n}`, liveQuote = g.shippingMethod === 'live' ? chosen[g.shopId]?.quoteId : undefined
        if (liveQuote) {
          // 0022 columns only for live rates, so this path also runs before 0022 exists (no live quote can exist then).
          // The 0022 trigger re-checks the quote (same shop, amount, unexpired, unused) and marks it used.
          await tx`insert into vendor_orders (id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, history, shipping_method, shipping_rate_quote_id)
            values (${voId}, ${id}, ${g.shopId}, ${g.items}, ${g.delivery}, ${g.processingDays}, ${g.subtotalCents}, ${g.shippingCents}, ${g.taxCents},
              ${fee}, ${g.subtotalCents + g.shippingCents - fee}, ${status}, ${[{ status, at: new Date().toISOString() }]}, 'live', ${liveQuote})`
        } else {
          await tx`insert into vendor_orders (id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, history)
            values (${voId}, ${id}, ${g.shopId}, ${g.items}, ${g.delivery}, ${g.processingDays}, ${g.subtotalCents}, ${g.shippingCents}, ${g.taxCents},
              ${fee}, ${g.subtotalCents + g.shippingCents - fee}, ${status}, ${[{ status, at: new Date().toISOString() }]})`
        }
      }
      await audit(email, `Order ${id} placed (${quote.shops.length} shops, ${formatCents(quote.totalCents)})`, tx)
      return { id, total: quote.totalCents, paid, replay: false }
    }).catch((e: any) => { rateConflict(e); throw e })

    if (result.replay) return replayCheckout(result.id)
    let paymentOut: any = { mode: 'none' }
    if (!result.paid) paymentOut = await resumeCheckoutPayment(result.id)
    else notifyPaid(result.id)
    const order = await loadOrder(result.id)
    return { order: strip(order), accessKey: order!._accessKey, payment: paymentOut }
  })

  // Only the buyer or holder of this order's existing access key can resume. No new order is created.
  r.post('/api/orders/:id/payment', async (ctx) => {
    checkoutPaymentMode()
    const o = await loadOrder(ctx.params.id)
    if (!o) return notFound('Order')
    const user = await currentUser(ctx)
    if (!(o.buyerId && user?.id === o.buyerId) && !(typeof ctx.body?.key === 'string' && ctx.body.key === o._accessKey))
      fail(403, 'FORBIDDEN', 'You do not have access to this order.')
    limitCheckout(ctx.ip, user ? 'user:' + user.id : 'email:' + o.email)
    return json(200, { data: await replayCheckout(o.id) }, corsHeaders(ctx.req.headers.get('origin')))
  })

  r.get('/api/orders/:id', async (ctx) => {
    const o = await loadOrder(ctx.params.id)
    if (!o) notFound('Order')
    if (!(await canSeeOrder(ctx, o))) fail(403, 'FORBIDDEN', 'You do not have access to this order.')
    return strip(o)
  })

  r.get('/api/orders', async (ctx) => {
    const u = await requireUser(ctx)
    const ids = await sql`select id from orders where buyer_id = ${u.id} order by created_at desc limit 100`
    return Promise.all(ids.map(async (x: any) => strip(await loadOrder(x.id))))
  })

  // ---------- Reviews (verified purchases only) ----------
  // The vendor order a review (or a review photo) is for, checked once for both routes: only its buyer (signed in, or a
  // guest with the order's access key), and only once it was delivered or picked up.
  const reviewableOrder = async (ctx: Ctx, vendorOrderId: unknown, key: unknown) => {
    const [vo] = await sql`select vo.*, o.buyer_id, o.email, o.access_key, o.contact from vendor_orders vo join orders o on o.id = vo.order_id where vo.id = ${String(vendorOrderId || '')}`
    if (!vo) notFound('Order')
    const u = await currentUser(ctx)
    const owns = (u && u.id === vo.buyer_id) || (key && key === vo.access_key)
    if (!owns) fail(403, 'FORBIDDEN', 'Only the buyer can review this order.')
    if (!COMPLETED_VENDOR_STATUSES.includes(vo.status)) fail(409, 'NOT_DELIVERED', 'You can review this item once it has been delivered or picked up.')
    return { vo, u }
  }

  // WP8: one photo for a review, uploaded before the review is sent. Images only, stored under this vendor order's name so
  // POST /api/reviews accepts only this order's own uploads. Buyers can't use POST /api/media (sellers and staff only).
  r.post('/api/reviews/photos', async (ctx) => {
    const form = ctx.body instanceof FormData ? ctx.body : null
    const field = (k: string) => { const v = form?.get(k); return typeof v === 'string' ? v : '' }
    const { vo, u } = await reviewableOrder(ctx, field('vendorOrderId'), field('key'))
    limitPublicRoute(ctx, 'reviewPhoto', u?.id ?? null)
    const file = form?.get('file')
    if (!file || typeof file === 'string') invalid([{ field: 'file', message: 'Choose a photo' }])
    const f = file as File
    const type = detectMediaType(new Uint8Array(await f.slice(0, 64).arrayBuffer()))
    if (!type || !(REVIEW_PHOTO_TYPES as readonly string[]).includes(type) || f.size > MEDIA_TYPES[type].maxBytes)
      invalid([{ field: 'file', message: 'Use a JPG, PNG or WebP photo under 10 MB' }])
    const { ext } = MEDIA_TYPES[type!]
    const url = await storeFile(new File([f], `upload.${ext}`, { type: type! }), reviewPhotoKey(vo.id, uid('rp'), ext))
    return { url, type, bytes: f.size }
  })

  r.post('/api/reviews', async (ctx) => {
    const { vendorOrderId, productId, rating, body = '', key, photos: rawPhotos } = ctx.body || {}
    const { vo, u } = await reviewableOrder(ctx, vendorOrderId, key)
    if (!vo.items.some((i: any) => i.productId === productId)) invalid([{ field: 'productId', message: 'This item is not part of the order' }])
    const stars = Number(rating)
    if (!(stars >= 1 && stars <= 5 && Number.isInteger(stars))) invalid([{ field: 'rating', message: 'Choose 1 to 5 stars' }])
    if (String(body).length > 2000) invalid([{ field: 'body', message: 'Keep your review under 2,000 characters' }])
    const { photos, details } = parseReviewPhotos(rawPhotos, vo.id, mediaRules())
    if (details.length) invalid(details)
    const name = (u?.fullName || vo.contact.fullName || 'Buyer').split(' ')
    const id = uid('rev'), author = name[0] + (name[1] ? ' ' + name[1][0] + '.' : '')
    try {
      // Without photos the insert names no new column, so it works before migration 0019 too.
      const [row] = photos.length
        ? await sql`insert into reviews (id, product_id, shop_id, vendor_order_id, user_id, author_name, rating, body, photos)
          values (${id}, ${productId}, ${vo.shop_id}, ${vo.id}, ${u?.id || null}, ${author}, ${stars}, ${String(body).trim()}, ${JSON.stringify(photos)}::jsonb) returning *`
        : await sql`insert into reviews (id, product_id, shop_id, vendor_order_id, user_id, author_name, rating, body)
          values (${id}, ${productId}, ${vo.shop_id}, ${vo.id}, ${u?.id || null}, ${author}, ${stars}, ${String(body).trim()}) returning *`
      return toReview(row)
    } catch (e: any) {
      if ((e?.errno ?? e?.code) === '42703') return fail(503, 'REVIEW_PHOTOS_UNAVAILABLE', 'Review photos aren’t available yet. Send your review without photos.')
      return fail(409, 'ALREADY_REVIEWED', 'You already reviewed this item.')
    }
  })

  // ---------- Messages ----------
  r.post('/api/messages', async (ctx) => {
    const u = await currentUser(ctx)
    limitPublicRoute(ctx, 'messageStart', u?.id ?? null)
    const { shopId, productId = null, body, email } = ctx.body || {}
    const text = String(body || '').trim()
    if (!text) invalid([{ field: 'body', message: 'Write a message' }])
    if (text.length > 2000) invalid([{ field: 'body', message: 'Keep messages under 2,000 characters' }])
    const from = u?.email || String(email || '').trim().toLowerCase()
    if (!isEmail(from)) invalid([{ field: 'email', message: 'Enter your email so the maker can reply' }])
    const [s] = await sql`select s.id, s.name, u.email as owner_email from shops s join users u on u.id = s.owner_id where s.id = ${shopId} and s.status = 'approved'`
    if (!s) notFound('Shop')
    const [p] = productId ? await sql`select id, title from products where id = ${productId} and shop_id = ${shopId} and status = 'published'` : [null]
    if (productId && !p) notFound('Product')
    const msg = { from: 'buyer', body: text, at: new Date().toISOString() }
    // Email is a contact address, never proof of ownership. Guests always start a new thread.
    // The first message holds a server-only account binding; legacy threads fail closed.
    let [t] = u ? await sql`select * from threads where shop_id = ${shopId} and messages->0->>'buyerUserId' = ${u.id} and product_id is not distinct from ${p?.id || null}` : []
    if (t) [t] = await sql`update threads set messages = messages || ${[msg]}::jsonb, updated_at = now() where id = ${t.id} returning *`
    else [t] = await sql`insert into threads (id, shop_id, buyer_email, buyer_name, product_id, product_title, messages)
      values (${uid('thr')}, ${shopId}, ${from}, ${u?.fullName || from}, ${p?.id || null}, ${p?.title || null}, ${[{ ...msg, ...(u ? { buyerUserId: u.id } : {}) }]}) returning *`
    sendMail(s.owner_email, ...mail.buyerQuestion(text))
    return toThread(t, s.name)
  })

  r.get('/api/messages/threads', async (ctx) => {
    const u = await requireUser(ctx)
    const rows = u.role === 'seller'
      ? await sql`select t.*, s.name as shop_name from threads t join shops s on s.id = t.shop_id where t.shop_id = ${u.shopId} order by t.updated_at desc`
      : await sql`select t.*, s.name as shop_name from threads t join shops s on s.id = t.shop_id where t.messages->0->>'buyerUserId' = ${u.id} order by t.updated_at desc`
    return rows.map((t: any) => toThread(t, t.shop_name))
  })

  r.post('/api/messages/threads/:id', async (ctx) => {
    const u = await requireUser(ctx)
    limitPublicRoute(ctx, 'messageReply', u.id)
    const [t] = await sql`select t.*, s.name as shop_name, ou.email as owner_email, s.status as shop_status from threads t join shops s on s.id = t.shop_id join users ou on ou.id = s.owner_id where t.id = ${ctx.params.id}`
    if (!t) notFound('Conversation')
    const isSeller = u.role === 'seller' && t.shop_id === u.shopId
    if (!isSeller && t.messages?.[0]?.buyerUserId !== u.id) fail(403, 'FORBIDDEN', 'Not your conversation')
    if (isSeller) assertShopAccess(t.shop_status, 'communication')
    const text = String(ctx.body?.body || '').trim()
    if (!text) invalid([{ field: 'body', message: 'Write a message' }])
    if (text.length > 2000) invalid([{ field: 'body', message: 'Keep messages under 2,000 characters' }])
    const [row] = await sql`update threads set messages = messages || ${[{ from: isSeller ? 'seller' : 'buyer', body: text, at: new Date().toISOString() }]}::jsonb, updated_at = now() where id = ${t.id} returning *`
    sendMail(isSeller ? t.buyer_email : t.owner_email, ...mail.threadReply(isSeller, t.shop_name, text))
    return toThread(row, t.shop_name)
  })
}

const toThread = (t: any, shopName: string) => ({ id: t.id, shopId: t.shop_id, shopName, buyerEmail: t.buyer_email, buyerName: t.buyer_name, productId: t.product_id, productTitle: t.product_title, messages: t.messages.map(({ buyerUserId, ...message }: any) => message), updatedAt: t.updated_at })
