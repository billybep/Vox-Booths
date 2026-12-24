// TEST FIXTURE ONLY: this is not the VoxBazaar API.
// An in-memory HTTP server that answers the web app's /api/* calls with synthetic data, in the response shapes of the
// committed backend (fix/backend-security-p0 @ 95cfbf4; tests/contract checks the shapes). It lets the browser tests drive
// the real production build of apps/web without a database, Stripe or any network service. It listens on loopback only.
//
// It models the API's rules that matter to the UI (sessions with single-use refresh tokens, order ownership, listing
// versions, validation, payments switched off) but it does NOT enforce authorization like the API. Who may do what must
// also be verified against the real backend: see tests/integration.
import http from 'node:http'
import { createHash } from 'node:crypto'
import { handle3b, reset3b, openReports3b } from './admin-data.mjs'
import { handleBazaarDays, resetBazaarDays, shopBazaarDays } from './bazaar-days.mjs'
import { handleFollows, resetFollows } from './follows.mjs'
import { handleLive, resetLive, setLive, liveRings } from './live.mjs'
import { buyerShipment, handleAdminShipments, handleLabels, handleShipping, labelFields, liveQuoteFor, orderRateCheck, resetShipping, setShipping, shippingState } from './shipping.mjs'
// Synthetic catalog owned by the tests (regenerate with snapshot-catalog.mjs); the API's seed is never imported here.
import catalog from './catalog.json' with { type: 'json' }
import { SITE_IMAGE_SLOTS } from '../../../../../packages/shared/src/site-images.ts'

const { SHOPS, PRODUCTS: SEED_PRODUCTS, CATEGORIES, US_STATES } = catalog

// Seed products carry fewer fields than the API returns; fill the rest the way toProduct would.
const PRODUCTS = SEED_PRODUCTS.map((p) => ({ videoUrl: '', dimensions: '', moderationReason: null, featured: false, weightOz: null, personalization: null, variants: null,
  processingDays: null, ratingAvg: null, ratingCount: 0, ...p, updatedAt: p.createdAt }))

// ---- Synthetic accounts. The password is a fixture string accepted for every account below; it is not a credential. ----
export const FIXTURE_PASSWORD = 'fixture-only-Passw0rd'
// Synthetic staff MFA enrollment values (routes/mfa.ts); none of them is a real credential.
export const ENROLLMENT_FIXTURE = { token: 'fixture-setup-token-not-a-secret', secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', code: '123456', email: 'new.staff@example.com' }
const account = (id, fullName, role, extra = {}) => ({ id, fullName, role, staffRole: null, shopId: null, status: 'active', ...extra })
const ACCOUNTS = {
  'buyer.a@example.com': account('usr_fx_buyer_a', 'Avery Buyer', 'buyer'),
  'buyer.b@example.com': account('usr_fx_buyer_b', 'Blake Buyer', 'buyer'),
  'seller.a@example.com': account('usr_fx_seller_a', 'Sam Seller', 'seller', { shopId: 'shp_blueridge' }),
  'seller.b@example.com': account('usr_fx_seller_b', 'Riley Seller', 'seller', { shopId: 'shp_greenmtn' }),
  'superadmin@example.com': account('usr_fx_super', 'Sky Admin', 'admin', { staffRole: 'super_admin' }),
  'moderator@example.com': account('usr_fx_mod', 'Morgan Moderator', 'admin', { staffRole: 'moderator' }),
  'support@example.com': account('usr_fx_support', 'Sage Support', 'admin', { staffRole: 'support' }),
  'disabled@example.com': account('usr_fx_disabled', 'Dana Disabled', 'buyer', { status: 'disabled' }),
}
// Role mode (setRole) signs every request in as one of these, for page tests that don't exercise sign-in itself.
const ROLE_USERS = {
  buyer: 'buyer.a@example.com', seller: 'seller.a@example.com', admin: 'superadmin@example.com', moderator: 'moderator@example.com', support: 'support@example.com',
}
const userDto = (email) => { const a = ACCOUNTS[email]; return a && { id: a.id, email, fullName: a.fullName, role: a.role, staffRole: a.staffRole, shopId: a.shopId, status: a.status } }

const err = (status, code, message, details) => [status, { error: { code, message, ...(details ? { details } : {}) } }]
const invalid = (details) => err(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', details)
const ok = (data, meta = {}) => [200, { data, meta }]

// ---- Catalog (seed fixtures in API shapes) ----
const stateName = (s) => US_STATES[s] || s
const shopOf = (id) => SHOPS.find((s) => s.id === id)
const productCount = (id) => PRODUCTS.filter((p) => p.shopId === id).length
// Store hours days off, like apps/api/src/lib/store-hours.ts storeHoursStatus (closures part only; no weekly hours are evaluated).
const fxToday = (tz = 'America/New_York') => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const fxDate = (plus) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + plus * 86400e3))
const fxDay = (d, o) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', ...o })
const fxRange = (a, b) => a === b ? fxDay(a, { month: 'short', day: 'numeric' }) : `${fxDay(a, { month: 'short', day: 'numeric' })} – ${fxDay(b, a.slice(0, 7) === b.slice(0, 7) ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}`
function fxHoursStatus(h) {
  const today = fxToday(h.timeZone), list = h.closures || []
  const cur = list.find((c) => c.start <= today && c.end >= today), next = list.find((c) => c.start > today)
  const nextClosure = next ? { ...next, label: fxRange(next.start, next.end) } : null
  if (cur) return { openNow: false, hoursToday: null, opensNext: null, nextClosure,
    closedToday: { note: cur.note, until: cur.end, backOn: fxDay(new Date(Date.parse(cur.end + 'T12:00:00Z') + 86400e3).toISOString().slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' }) } }
  return { openNow: false, hoursToday: null, opensNext: null, closedToday: null, nextClosure }
}
const publicShop = (s) => { const { ownerId, verification, ...rest } = s; return { ...rest, stateName: stateName(s.state), verified: true, ratingAvg: null, ratingCount: 0, productCount: productCount(s.id), featured: !!s.featured } }
const summary = (s) => ({ id: s.id, slug: s.slug, name: s.name, city: s.city, state: s.state, logo: s.logo, brandColor: s.brandColor, founding: s.founding, verified: true, pickup: !!s.shipping.pickup, ratingAvg: null, ratingCount: 0 })
const fromPrice = (p) => { const base = p.salePriceCents ?? p.priceCents; const o = p.variants?.options || []; return o.some((x) => x.priceCents) ? Math.min(...o.map((x) => x.priceCents ?? base)) : base }
const listing = (p) => { const s = shopOf(p.shopId); return { ...p, processingDays: p.processingDays || null, ratingAvg: null, ratingCount: 0, fromPriceCents: fromPrice(p), hasPriceRange: !!p.variants?.options?.some((o) => o.priceCents),
  freeShipping: s.shipping.flatRateCents === 0 || (s.shipping.freeOverCents != null && fromPrice(p) >= s.shipping.freeOverCents), shop: summary(s) } }
const cats = () => CATEGORIES.map((c) => ({ ...c, active: true, productCount: PRODUCTS.filter((p) => p.category === c.slug).length }))

const fxInsights = (shops) => { const mon = new Date(); mon.setUTCHours(0, 0, 0, 0); mon.setUTCDate(mon.getUTCDate() - ((mon.getUTCDay() + 6) % 7))
  const weekly = Array.from({ length: 8 }, (_, i) => ({ weekStart: new Date(mon.getTime() - (7 - i) * 7 * 86400e3).toISOString().slice(0, 10), orders: i % 3, salesCents: (i % 3) * 2450 }))
  return { weekly, last30: { orders: 4, salesCents: 9800 }, prev30: { orders: 2, salesCents: 4900 }, averageOrderCents: 2450,
    topProducts: [{ productId: 'prd_fx_mug', slug: 'speckled-stoneware-mug', title: 'Speckled Stoneware Mug, 14 oz', units: 3, salesCents: 7350 }],
    ...(shops ? { topShops: [{ shopId: 'shp_fx', name: 'Blue Ridge Clayworks', orders: 4, salesCents: 9800 }] } : {}) } }

function products(q) {
  let list = PRODUCTS.map(listing)
  // Typo tolerance like lib/search.ts, reduced to one fixture word: "ceramc" → "ceramic".
  let didYouMean = null
  if (q.get('q')) {
    const match = (t) => list.filter((p) => (p.title + ' ' + p.description + ' ' + p.shop.name).toLowerCase().includes(t))
    const t = q.get('q').toLowerCase(), hits = match(t)
    if (!hits.length && t === 'ceramc') { didYouMean = 'ceramic'; list = match('ceramic') } else list = hits
  }
  if (q.get('category')) list = list.filter((p) => p.category === q.get('category'))
  // ?ids= lists these slugs only, like the API (recently viewed, saved items).
  const ids = (q.get('ids') || '').split(',').filter(Boolean)
  if (ids.length) list = list.filter((p) => ids.includes(p.slug))
  if (q.get('state')) list = list.filter((p) => p.shop.state === q.get('state'))
  for (const t of (q.get('tags') || '').split(',').filter(Boolean)) list = list.filter((p) => t === 'pickup' ? p.shop.pickup : t === 'free-shipping' ? p.freeShipping : t === 'in-stock' ? p.stock !== 0 : t === 'on-sale' ? p.salePriceCents != null : t === 'personalized' ? !!p.personalization : p.tags.includes(t))
  const min = q.get('minPriceCents'), max = q.get('maxPriceCents')
  if (min) list = list.filter((p) => p.fromPriceCents >= Number(min))
  if (max) list = list.filter((p) => p.fromPriceCents <= Number(max))
  const sort = q.get('sort') || 'newest'
  list.sort((a, b) => sort === 'price-asc' ? a.fromPriceCents - b.fromPriceCents : sort === 'price-desc' ? b.fromPriceCents - a.fromPriceCents : b.createdAt.localeCompare(a.createdAt))
  const limit = Math.min(60, Math.max(1, Number(q.get('limit')) || 24)), page = Math.max(1, Number(q.get('page')) || 1)
  return [200, { data: list.slice((page - 1) * limit, page * limit), meta: { total: list.length, page, limit, ...(q.get('q') ? { didYouMean } : {}) } }]
}

function quote(body) {
  const groups = {}
  for (const line of body.items || []) {
    const p = PRODUCTS.find((x) => x.id === line.productId); if (!p) continue
    const s = shopOf(p.shopId); const opt = p.variants?.options.find((o) => o.label === line.variant)
    const unit = opt?.priceCents ?? p.salePriceCents ?? p.priceCents
    const g = groups[s.id] ||= { shopId: s.id, shop: summary(s), processingDays: s.shipping.processingDays, items: [], delivery: body.delivery?.[s.id] === 'pickup' && s.shipping.pickup ? 'pickup' : 'ship',
      flatRateCents: s.shipping.flatRateCents, freeOverCents: s.shipping.freeOverCents, pickupAvailable: !!s.shipping.pickup, subtotalCents: 0 }
    g.items.push({ productId: p.id, slug: p.slug, title: p.title, image: p.images[0], variant: line.variant ?? null, variantName: p.variants?.name || null, personalization: line.personalization ?? null, quantity: line.quantity, unitCents: unit, lineCents: unit * line.quantity })
    g.subtotalCents += unit * line.quantity
  }
  const shops = Object.values(groups).map((g) => { const flat = g.delivery === 'pickup' || (g.freeOverCents != null && g.subtotalCents >= g.freeOverCents) ? 0 : g.flatRateCents; const live = liveQuoteFor(g, body), shippingCents = live.shippingCents ?? flat
    return { ...g, liveRates: live.shippingMethod === 'live', shippingMethod: live.shippingMethod, shippingOptions: live.shippingOptions, selectedQuoteId: live.selectedQuoteId, shippingCents, taxCents: 0, totalCents: g.subtotalCents + shippingCents } })
  const itemsCents = shops.reduce((a, g) => a + g.subtotalCents, 0), shippingCents = shops.reduce((a, g) => a + g.shippingCents, 0)
  const st = body.destination?.state
  return { currency: 'USD', shops, errors: [], itemsCents, shippingCents, taxCents: 0, taxEstimated: !st, taxRegion: st || null, totalCents: itemsCents + shippingCents, platformFeeRate: 0.05 }
}

// ---- Seller A's shop (Blue Ridge Clayworks) ----
const blue = SHOPS[0]
const blueSummary = { id: blue.id, slug: blue.slug, name: blue.name, city: blue.city, state: blue.state, logo: blue.logo }
const sellerProducts = () => PRODUCTS.filter((p) => p.shopId === blue.id)
const FLOW = { awaiting_shipment: ['shipped', 'cancelled'], shipped: ['delivered'], preparing_pickup: ['ready_for_pickup', 'cancelled'], ready_for_pickup: ['picked_up'] }
const sellerOrder = (o) => ({ orderId: o.id.replace('vo_', 'ord_'), shopId: blue.id, shop: blueSummary, taxCents: 0, carrier: null, tracking: null, history: [], ...o })
const BUSY_SELLER_ORDERS = [
  sellerOrder({ id: 'vo_sample_1', createdAt: '2026-10-30T15:00:00Z', delivery: 'ship', status: 'awaiting_shipment', processingDays: [2, 4], subtotalCents: 6800, shippingCents: 600, platformFeeCents: 340, payoutCents: 7060,
    items: [{ productId: 'prd_002', title: 'Speckled Stoneware Mug, 14 oz', variant: 'Oatmeal', quantity: 2, image: PRODUCTS[1].images[0], lineCents: 6800 }],
    buyer: { name: 'Sample Buyer', email: 'sample.buyer@example.com', phone: '' }, shipTo: { name: 'Sample Buyer', line1: '100 Example St', line2: '', city: 'Richmond', state: 'VA', zip: '23219' } }),
  sellerOrder({ id: 'vo_sample_2', createdAt: '2026-10-28T15:00:00Z', delivery: 'pickup', status: 'ready_for_pickup', processingDays: [2, 4], subtotalCents: 2800, shippingCents: 0, platformFeeCents: 140, payoutCents: 2660,
    items: [{ productId: 'prd_001', title: 'Tenmoku Glazed Tea Bowl', variant: null, quantity: 1, image: PRODUCTS[0].images[0], lineCents: 2800 }],
    buyer: { name: 'Sample Pickup Buyer', email: 'sample.pickup@example.com', phone: '' }, shipTo: null }),
  sellerOrder({ id: 'vo_sample_3', createdAt: '2026-10-20T15:00:00Z', delivery: 'ship', status: 'shipped', processingDays: [2, 4], subtotalCents: 7500, shippingCents: 0, platformFeeCents: 375, payoutCents: 7125, carrier: 'USPS', tracking: '9400100000000000000000',
    items: [{ productId: 'prd_003', title: 'Matte Ceramic Bud Vase', variant: null, quantity: 1, image: PRODUCTS[2].images[0], lineCents: 4100 }, { productId: 'prd_005', title: 'Ceramic Trinket Dish', variant: null, quantity: 2, image: PRODUCTS[4].images[0], lineCents: 3400 }],
    buyer: { name: 'Sample Buyer Three', email: 'sample.three@example.com', phone: '' }, shipTo: { name: 'Sample Buyer Three', line1: '9 Example Rd', line2: '', city: 'Baltimore', state: 'MD', zip: '21201' } }),
]

// ---- Buyer orders (synthetic): Buyer A, Buyer B and one guest order with an access key ----
const buyerOrder = (id, buyer, email, accessKey, productIds) => {
  const vos = productIds.map((pid, i) => { const p = PRODUCTS.find((x) => x.id === pid), s = shopOf(p.shopId)
    return { id: `${id}-${i + 1}`, orderId: id, shopId: s.id, shop: { id: s.id, slug: s.slug, name: s.name, city: s.city, state: s.state, logo: s.logo }, items: [{ productId: p.id, slug: p.slug, title: p.title, image: p.images[0], variant: null, quantity: 1, unitCents: p.priceCents, lineCents: p.priceCents }],
      delivery: 'ship', processingDays: [2, 4], subtotalCents: p.priceCents, shippingCents: 500, taxCents: 0, platformFeeCents: Math.round(p.priceCents * 0.05), payoutCents: p.priceCents + 500 - Math.round(p.priceCents * 0.05),
      status: 'awaiting_shipment', carrier: null, tracking: null, history: [{ status: 'awaiting_shipment', at: '2026-11-01T15:00:00.000Z' }], createdAt: '2026-11-01T15:00:00.000Z', reviewedProductIds: [] } })
  const itemsCents = vos.reduce((a, v) => a + v.subtotalCents, 0), shippingCents = vos.reduce((a, v) => a + v.shippingCents, 0)
  return { id, createdAt: '2026-11-01T15:00:00.000Z', buyerId: buyer, email, contact: { fullName: email.split('@')[0], phone: '' }, address: { line1: '1 Example St', line2: '', city: 'Richmond', state: 'VA', zip: '23219' }, currency: 'USD',
    itemsCents, shippingCents, taxCents: 0, totalCents: itemsCents + shippingCents, payment: { status: 'paid', provider: 'none', paidAt: '2026-11-01T15:00:00.000Z' }, refunds: [], vendorOrders: vos, _accessKey: accessKey }
}
const BUYER_ORDERS = [
  buyerOrder('VB-FXA001', 'usr_fx_buyer_a', 'buyer.a@example.com', 'fixture-key-a', ['prd_001', 'prd_007']),
  buyerOrder('VB-FXB001', 'usr_fx_buyer_b', 'buyer.b@example.com', 'fixture-key-b', ['prd_012']),
  buyerOrder('VB-FXG001', null, 'guest@example.com', 'fixture-guest-key', ['prd_020']),
  // WP8: a delivered guest order, so the review form (stars, text, up to 3 photos) can be used.
  (() => { const o = buyerOrder('VB-FXR001', null, 'reviewer@example.com', 'fixture-review-key', ['prd_002']); o.vendorOrders[0].status = 'delivered'; return o })(),
]
const stripKey = ({ _accessKey, ...o }) => o
// WP8: a published review with photos on the first product (product pages are cached by the web server, so it is fixed).
const fxReview = (p, extra = {}) => ({ id: 'rvw_fx_photos', productId: p.id, productTitle: p.title, shopId: p.shopId, authorName: 'Sample R.', rating: 5,
  body: 'Sample review with photos.', reply: null, createdAt: '2026-11-20T15:00:00.000Z', photos: [PRODUCTS[3].images[0], PRODUCTS[4].images[0]], verifiedPurchase: true, ...extra })

// GET /api/home → proof (apps/api/src/lib/home-proof.ts). Counts come from the fixture catalog. TEST FIXTURE ONLY:
// the busy scenario adds sample reviews (marked "Sample") so the band's review cards can be tested.
const fxProofCounts = () => {
  const live = SHOPS.filter((s) => s.status === 'approved')
  return { makers: live.length, listings: PRODUCTS.filter((p) => p.status === 'published' && live.some((s) => s.id === p.shopId)).length, states: new Set(live.map((s) => s.state.toUpperCase())).size }
}
const FX_PROOF_REVIEWS = [
  { id: 'rvw_fx_proof1', authorName: 'Sample A.', rating: 5, body: 'Sample review: the glaze is even nicer in person and it arrived very well packed.', createdAt: '2026-12-18T15:00:00.000Z', p: 0 },
  { id: 'rvw_fx_proof2', authorName: 'Sample B.', rating: 5, body: 'Sample review: lovely work, and the maker answered my question the same day.', createdAt: '2026-12-15T15:00:00.000Z', p: 3 },
  { id: 'rvw_fx_proof3', authorName: 'Sample C.', rating: 4, body: 'Sample review: a little smaller than I expected, but beautifully made.', createdAt: '2026-12-10T15:00:00.000Z', p: 7 },
]

export function startFixtureApi({ port = 4000 } = {}) {
  // ---- Mutable state, reset per scenario ----
  let reviewsPosted = []
  const fxProof = () => ({ ...fxProofCounts(), ...(scenario === 'busy'
    ? { reviewCount: 12, averageRating: 4.8, reviews: FX_PROOF_REVIEWS.map(({ p, ...r }) => { const pr = PRODUCTS[p], sh = SHOPS.find((s) => s.id === pr.shopId); return { ...r, product: { slug: pr.slug, title: pr.title, image: pr.images?.[0] ?? null }, shop: { slug: sh.slug, name: sh.name } } }) }
    : { reviewCount: 0, averageRating: null, reviews: [] }) })
  let captchaKey = null, resetAvailable = false
  let scenario, role, sellerEdits, versions, noVersion, lastProductBody, orderEdits, shopEdit, shippingEdit, storeHoursEdit, planEdit, payoutOverride, adminShopEdits, adminProductEdits, failNext, disputeEdits
  const access = new Map(), refresh = new Map(), requests = []
  const stats = { refresh: 0, refreshReuse: 0, refreshRejected: 0, logins: 0, logouts: 0 }
  let seq = 0
  const fxPlan = () => ({ available: true, plan: planEdit, chosen: !!planEdit, status: 'none', priceCents: 1999, interval: 'month', currentPeriodEnd: null, cancelAtPeriodEnd: false, canManage: false })
  // H3 contracts (routes/admin.ts, routes/seller.ts on feature/h3-*): verification digests, staff enrollment tokens, conflicts.
  let digestVersions, conflictNext, verificationStatus, verifiedOnSubmit, enrollSeq, mfaEnrollment
  // Marketplace Admin › Stripe: shops whose refused payout setup was cleared (POST .../connect-reviews/:shopId/clear).
  let connectCleared = []
  const reset = (s = 'seed') => {
    scenario = s; disputeEdits = {}; sellerEdits = null; versions = {}; noVersion = false; lastProductBody = null; orderEdits = {}; shopEdit = null; shippingEdit = null; storeHoursEdit = null; planEdit = null
    reviewsPosted = []; connectCleared = []
    payoutOverride = null; adminShopEdits = {}; adminProductEdits = {}; failNext = []; reset3b(s); resetBazaarDays(); resetFollows(); resetLive(); resetShipping()
    digestVersions = {}; conflictNext = null; verificationStatus = 'verified'; verifiedOnSubmit = false; enrollSeq = 0; mfaEnrollment = { begun: false, confirmed: false, wrong: 0 }
  }
  // Synthetic stand-in for verification_digest(data): changes whenever the submission changes (changeVerification).
  const digestOf = (shopId) => createHash('sha256').update(`fixture-verification:${shopId}:${digestVersions[shopId] || 0}`).digest('hex')
  const takeConflict = () => { const c = conflictNext; conflictNext = null; return c }
  const CONFLICT_MESSAGES = { IS_SELLER: 'Seller accounts cannot be staff. Use a separate staff email.', LAST_SUPER_ADMIN: 'Keep at least one active Super Admin.' }
  reset(); role = null

  const versionOf = (p) => versions[p.id] || p.updatedAt || p.createdAt
  const withVersion = (p) => noVersion ? (({ updatedAt, ...rest }) => rest)(p) : { ...p, updatedAt: versionOf(p) }
  const bump = (id) => { versions[id] = new Date(Date.parse(versions[id] || '2026-11-03T10:00:00.000Z') + 60_000).toISOString() }
  const sellerList = () => sellerEdits || [...sellerProducts(), ...(scenario === 'busy' ? [{ ...PRODUCTS[4], id: 'prd_sample_draft', slug: 'sample-draft', title: 'Sample draft listing', status: 'draft', stock: 0 }] : [])]
  const sellerOrders = () => scenario !== 'busy' ? [] : BUSY_SELLER_ORDERS.map((o) => ({ ...o, ...(orderEdits[o.id] || {}), ...labelFields(o.id) }))
  const currentShop = () => ({ ...publicShop(blue), ownerId: 'usr_fx_seller_a', statusReason: '', createdAt: '2026-10-01T00:00:00.000Z', ...(scenario === 'pending' ? { status: 'pending', story: '' } : {}), ...(shopEdit || {}) })
  const currentShipping = () => shippingEdit || blue.shipping
  const payouts = () => {
    const status = payoutOverride || (scenario === 'pending' ? 'not_connected' : 'active'), vos = sellerOrders()
    const sum = (f) => vos.filter(f).reduce((a, v) => a + v.payoutCents, 0)
    return { status, feeRate: 0.05, availableCents: sum((v) => ['delivered', 'picked_up'].includes(v.status)), pendingCents: sum((v) => ['awaiting_shipment', 'shipped', 'preparing_pickup', 'ready_for_pickup'].includes(v.status)),
      orders: vos.map((v) => ({ id: v.id, status: v.status, subtotalCents: v.subtotalCents, shippingCents: v.shippingCents, platformFeeCents: v.platformFeeCents, payoutCents: v.payoutCents })),
      money: money(status, sum((v) => ['delivered', 'picked_up'].includes(v.status)), sum((v) => ['awaiting_shipment', 'shipped', 'preparing_pickup', 'ready_for_pickup'].includes(v.status))) }
  }
  // Like lib/seller-money.ts: 12 ET weeks ending this week (sample amounts; the pending scenario has none), payout buckets.
  const money = (status, readyCents, inProgressCents) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]))
    const monday = new Date(Date.UTC(+p.year, +p.month - 1, +p.day)); monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
    const sample = scenario === 'pending' ? [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] : [0, 2, 1, 3, 0, 2, 4, 3, 5, 2, 6, 3]
    const weeks = sample.map((n, i) => { const d = new Date(monday); d.setUTCDate(d.getUTCDate() - (11 - i) * 7)
      return { weekStart: d.toISOString().slice(0, 10), orders: n, salesCents: n * 4600, feeCents: n * 210, earningsCents: n * 4390 } })
    const totals = weeks.reduce((a, w) => ({ orders: a.orders + w.orders, salesCents: a.salesCents + w.salesCents, feeCents: a.feeCents + w.feeCents, earningsCents: a.earningsCents + w.earningsCents }), { orders: 0, salesCents: 0, feeCents: 0, earningsCents: 0 })
    const paid = scenario === 'pending' ? 0 : 87800
    // The pending scenario is a new shop under the new-seller payout hold: its first sale waits until the hold ends.
    const held = scenario === 'pending'
    return { timeZone: 'America/New_York', weeks, totals, hold: held ? { until: '2027-01-04T15:00:00.000Z' } : null,
      payouts: { paidCents: paid, heldCents: held ? 4390 : 0, sendingCents: paid ? 4390 : 0, needsReviewCents: 0, readyCents: status === 'active' ? 0 : readyCents, inProgressCents, lastPaidAt: paid ? '2026-12-11T17:00:00.000Z' : null } }
  }
  const dashboard = () => {
    const base = { shop: currentShop(), verification: { status: 'verified' }, payouts: { status: payoutOverride || 'active' }, stats: { salesCents: 0, payoutCents: 0, openOrders: 0, published: 6, products: 6, ratingAvg: null, ratingCount: 0 },
      recentOrders: [], unreadThreads: 0, insights: fxInsights(false), lowStock: sellerProducts().filter((p) => p.stock != null && p.stock <= 3).map((p) => ({ id: p.id, title: p.title, stock: p.stock })) }
    // Like lib/seller-onboarding.ts: the checklist, today and audience are decided by the API.
    const steps = (done) => { const list = Object.entries(done).map(([key, d]) => (key === 'booth' ? { key, done: d, missing: d ? [] : ['tagline', 'story'] } : { key, done: d })); const n = list.filter((x) => x.done).length
      return { steps: list, done: n, total: list.length, next: list.find((x) => !x.done)?.key ?? null } }
    const nextBazaarDay = { slug: 'harvest-makers-market', name: 'Harvest Makers Market', startsAt: '2027-01-16T15:00:00.000Z', claimClosesAt: '2027-01-15T15:00:00.000Z', boothClaimed: false }
    const today = { storeHours: { openNow: true, hoursToday: '10:00 AM – 6:00 PM ET', opensNext: null }, hasStoreHours: true, nextBazaarDay }
    const extras = { onboarding: steps({ booth: true, verification: true, payouts: payoutOverride ? payoutOverride === 'active' : true, product: true, storeHours: true, bazaarDay: false }), today,
      audience: { followers: 0, newFollowers30d: 0, buyers: 0, repeatBuyers: 0 } }
    if (scenario === 'busy') return { ...base, ...extras, today: { ...today, nextBazaarDay: { ...nextBazaarDay, boothClaimed: true } },
      onboarding: steps({ booth: true, verification: true, payouts: payoutOverride ? payoutOverride === 'active' : true, product: true, storeHours: true, bazaarDay: true }),
      audience: { followers: 12, newFollowers30d: 3, buyers: 2, repeatBuyers: 1 },
      stats: { ...base.stats, salesCents: 19400, payoutCents: 18430, openOrders: 2, products: 7, ratingAvg: 4.8, ratingCount: 5 }, recentOrders: sellerOrders(), unreadThreads: 2 }
    if (scenario === 'pending') return { ...base, ...extras, verification: { status: 'not_started' }, payouts: { status: 'not_connected' }, stats: { ...base.stats, published: 0, products: 2 }, lowStock: [],
      onboarding: steps({ booth: false, verification: false, payouts: false, product: false, storeHours: false, bazaarDay: false }),
      today: { storeHours: { openNow: false, hoursToday: null, opensNext: null }, hasStoreHours: false, nextBazaarDay } }
    return { ...base, ...extras }
  }
  const noLocation = new Set()
  const BUSY_SHOPS = {
    shp_greenmtn: { status: 'pending', verification: { status: 'submitted', businessType: 'individual', legalName: 'Sample Legal Name', phone: '(555) 010-0100', city: 'Burlington', state: 'VT' }, payoutStatus: 'not_connected' },
    shp_loom: { status: 'pending', verification: { status: 'not_started' }, payoutStatus: 'not_connected', boothProfileMissing: ['tagline', 'story'] },
    shp_indigooak: { status: 'suspended', statusReason: 'Sample: repeated late shipments' },
    shp_steelcity: { status: 'rejected', statusReason: 'Sample: items not handmade' },
  }
  const verificationOf = (sh) => { const o = scenario === 'busy' ? BUSY_SHOPS[sh.id] || {} : {}; return o.verification || { status: 'verified', businessType: 'individual', legalName: sh.name + ' owner (sample)', phone: '(555) 010-0000', city: sh.city, state: sh.state } }
  // Like GET /api/admin/sellers: a submitted verification carries its approval digest, for reviewers (sellers:review) only.
  const adminSellers = (viewer) => SHOPS.map((sh) => {
    const o = scenario === 'busy' ? BUSY_SHOPS[sh.id] || {} : {}, e = adminShopEdits[sh.id] || {}
    const verification = verificationOf(sh)
    const status = e.status || o.status || 'approved'
    const reviewer = ['super_admin', 'moderator'].includes(viewer?.staffRole)
    const detail = status === 'approved' && verification.status === 'submitted' ? { ...verification, status: 'verified' } : verification
    return { ...publicShop(sh), ownerId: sh.ownerId, status, statusReason: e.statusReason ?? o.statusReason ?? '', featured: e.featured ?? !!sh.featured, createdAt: '2026-10-01T00:00:00Z',
      owner: { fullName: sh.name + ' owner', email: sh.slug + '@example.com' },
      verificationDetail: reviewer ? { ...detail, digest: detail.status === 'submitted' ? digestOf(sh.id) : null } : detail, payoutStatus: o.payoutStatus || 'active',
      // Like lib/seller-onboarding.ts boothProfileMissing; a scenario can override it.
      boothProfileMissing: [...(o.boothProfileMissing || ['logo', 'cover', 'tagline', 'story'].filter((k) => !String(publicShop(sh)[k] ?? '').trim())), ...(noLocation.has(sh.id) ? ['location'] : [])] }
  })
  const adminProducts = () => {
    const extra = scenario === 'busy' ? [{ ...PRODUCTS[4], id: 'prd_sample_draft', slug: 'sample-draft', title: 'Sample draft listing', status: 'draft' }] : []
    return [...PRODUCTS, ...extra].map((p) => ({ ...listing(p), ...(scenario === 'busy' && p.id === 'prd_011' ? { status: 'removed', moderationReason: 'Sample: misleading description' } : {}), ...(adminProductEdits[p.id] || {}), updatedAt: p.createdAt }))
  }
  const adminStats = (user) => {
    const sel = adminSellers(), busy = scenario === 'busy', canOrders = ['super_admin', 'support'].includes(user?.staffRole)
    return { sellers: sel.filter((x) => x.status === 'approved').length, pendingSellers: sel.filter((x) => x.status === 'pending').length, products: adminProducts().filter((p) => p.status === 'published').length,
      orders: busy ? 2 : 0, gmvCents: busy ? 14900 : 0, feesCents: busy ? 745 : 0, openReports: openReports3b(), buyers: busy ? 2 : 1, insights: fxInsights(true), recentOrders: busy && canOrders ? BUYER_ORDERS.slice(0, 2).map(stripKey) : [] }
  }

  // ---- Sessions: access tokens in memory, single-use refresh tokens in an httpOnly cookie (like the API) ----
  const issue = (email) => { seq++; const a = `fx_at_${seq}`, r = `fx_rt_${seq}`; access.set(a, { email, expired: false }); refresh.set(r, { email, used: false, revoked: false }); return { a, r } }
  const refreshCookie = (token, maxAge) => `vb_refresh=${encodeURIComponent(token)}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
  const cookieValue = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0])).vb_refresh
  const currentUser = (req) => {
    if (role) return userDto(ROLE_USERS[role])
    const t = (req.headers.authorization || '').replace(/^Bearer /, ''), a = access.get(t)
    return a && !a.expired ? userDto(a.email) : null
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://fixture'), q = url.searchParams
    let raw = ''; for await (const c of req) raw += c
    const body = raw && (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw) : {}
    if (url.pathname.startsWith('/api/')) requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(q), body: raw ? body : undefined })
    const inject = failNext.find((f) => f.method === req.method && url.pathname.startsWith(f.path))
    if (inject) failNext = failNext.filter((f) => f !== inject)
    const send = ([status, obj], headers = {}) => {
      if (inject?.apply && status < 300) [status, obj] = err(inject.status, inject.code, inject.message)
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj))
    }
    if (inject && !inject.apply) return send(err(inject.status, inject.code, inject.message))
    const user = currentUser(req), path = url.pathname, key = `${req.method} ${path}`
    const unauthenticated = () => send(err(401, 'UNAUTHENTICATED', 'Please sign in to continue.'))

    // ---- Auth ----
    // Like routes/auth.ts: the security check (Turnstile) is off until a site key is configured; then sign-in and sign-up need a passing token.
    if (key === 'GET /api/auth/captcha') return send(ok({ provider: captchaKey ? 'turnstile' : null, siteKey: captchaKey }))
    if (captchaKey && (key === 'POST /api/auth/login' || key === 'POST /api/auth/register') && body.captchaToken !== 'fixture-captcha-pass')
      return send(err(422, 'CAPTCHA_FAILED', 'Please complete the security check and try again.', [{ field: 'captchaToken', message: 'Complete the security check' }]))
    if (key === 'POST /api/auth/login') {
      const email = String(body.email || '').trim().toLowerCase(), a = ACCOUNTS[email]
      if (!a || body.password !== FIXTURE_PASSWORD) return send(err(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.'))
      if (a.status !== 'active') return send(err(403, 'ACCOUNT_DISABLED', 'This account has been disabled. Contact support@voxbazaar.com.'))
      stats.logins++; const { a: at, r } = issue(email)
      return send(ok({ user: userDto(email), accessToken: at }), { 'Set-Cookie': refreshCookie(r, 2592000) })
    }
    if (key === 'POST /api/auth/register') {
      const email = String(body.email || '').trim().toLowerCase(), details = []
      if (!String(body.fullName || '').trim()) details.push({ field: 'fullName', message: 'Enter your name' })
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) details.push({ field: 'email', message: 'Enter a valid email address' })
      if (!(typeof body.password === 'string' && body.password.length >= 8 && /[a-z]/i.test(body.password) && /\d/.test(body.password))) details.push({ field: 'password', message: 'At least 8 characters with a letter and a number' })
      if (details.length) return send(invalid(details))
      if (ACCOUNTS[email]) return send(invalid([{ field: 'email', message: 'An account with this email already exists. Sign in instead.' }]))
      ACCOUNTS[email] = account('usr_fx_' + seq, String(body.fullName).trim(), 'buyer')
      const { a: at, r } = issue(email)
      return send(ok({ user: userDto(email), accessToken: at }), { 'Set-Cookie': refreshCookie(r, 2592000) })
    }
    if (key === 'POST /api/seller/applications') {   // like routes/seller.ts + lib/seller-signup.ts: category, city, state optional
      const email = String(body.email || '').trim().toLowerCase(), details = []
      if (String(body.shopName || '').trim().length < 3) details.push({ field: 'shopName', message: 'Shop name must be at least 3 characters' })
      if (!user) {
        if (!String(body.fullName || '').trim()) details.push({ field: 'fullName', message: 'Enter your name' })
        if (ACCOUNTS[email]) details.push({ field: 'email', message: 'An account with this email exists. Sign in first.' })
      }
      if (details.length) return send(invalid(details))
      return send(err(503, 'SERVICE_UNAVAILABLE', 'Fixture does not create shops.'))
    }
    if (key === 'POST /api/auth/refresh') {
      stats.refresh++
      if (role) return send(ok({ accessToken: 'fixture-role-token', user: userDto(ROLE_USERS[role]) }))
      const token = body.refreshToken || cookieValue(req), entry = token && refresh.get(decodeURIComponent(token))
      if (!entry || entry.revoked) { stats.refreshRejected++; return send(err(401, 'UNAUTHENTICATED', token ? 'Session expired' : 'No session')) }
      if (entry.used) { stats.refreshReuse++; stats.refreshRejected++; return send(err(401, 'UNAUTHENTICATED', 'Session expired')) }
      entry.used = true
      const { a: at, r } = issue(entry.email)
      return send(ok({ accessToken: at, user: userDto(entry.email) }), { 'Set-Cookie': refreshCookie(r, 2592000) })
    }
    if (key === 'POST /api/auth/logout') {
      const token = cookieValue(req), entry = token && refresh.get(decodeURIComponent(token))
      if (entry) entry.revoked = true
      stats.logouts++
      return send(ok({ signedOut: true }), { 'Set-Cookie': refreshCookie('', 0) })
    }
    if (key === 'GET /api/auth/me') return user ? send(ok(user)) : unauthenticated()
    // Like routes/auth.ts: off by default (uniform 503); when on, the same answer for every valid email.
    if (key === 'GET /api/auth/password-reset') return send(ok({ available: resetAvailable }))
    if (key === 'POST /api/auth/password-reset') {
      if (!resetAvailable) return send(err(503, 'PASSWORD_RESET_UNAVAILABLE', 'Password reset is temporarily unavailable. Please try again later.'))
      if (captchaKey && body.captchaToken !== 'fixture-captcha-pass') return send(err(422, 'CAPTCHA_FAILED', 'Please complete the security check and try again.', [{ field: 'captchaToken', message: 'Complete the security check' }]))
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email || '').trim())) return send(invalid([{ field: 'email', message: 'Enter a valid email address' }]))
      return send(ok({ requested: true }))
    }
    // Signed-in areas answer 401 without a valid access token, so the client's refresh-and-retry path runs.
    if (!user && !path.startsWith('/api/admin/mfa/') && (/^\/api\/(seller|admin)\//.test(path) || key === 'GET /api/orders' || key === 'GET /api/messages/threads')) return unauthenticated()

    // ---- Buyer orders ----
    if (key === 'GET /api/orders') return send(ok(BUYER_ORDERS.filter((o) => o.buyerId === user.id).map(stripKey)))
    const om = path.match(/^\/api\/orders\/([^/]+)$/)
    if (om && req.method === 'GET') {
      const o = BUYER_ORDERS.find((x) => x.id === decodeURIComponent(om[1])); if (!o) return send(err(404, 'NOT_FOUND', 'Order not found'))
      const staff = ['super_admin', 'support'].includes(user?.staffRole)
      const withReviews = { ...o, vendorOrders: o.vendorOrders.map((v) => ({ ...v, shipment: buyerShipment(v.id), reviewedProductIds: [...v.reviewedProductIds, ...reviewsPosted.filter((r) => r.vendorOrderId === v.id).map((r) => r.productId)] })) }
      if (staff || (o.buyerId && user?.id === o.buyerId) || (q.get('key') && q.get('key') === o._accessKey)) return send(ok(stripKey(withReviews)))
      return send(err(403, 'FORBIDDEN', 'You do not have access to this order.'))
    }
    if (key === 'POST /api/reviews') {
      const vo = BUYER_ORDERS.flatMap((o) => o.vendorOrders.map((v) => ({ o, v }))).find((x) => x.v.id === body.vendorOrderId)
      if (!vo) return send(err(404, 'NOT_FOUND', 'Order not found'))
      if (!((vo.o.buyerId && user?.id === vo.o.buyerId) || body.key === vo.o._accessKey)) return send(err(403, 'FORBIDDEN', 'Only the buyer can review this order.'))
      if (body.photos !== undefined && (!Array.isArray(body.photos) || body.photos.length > 3)) return send(invalid([{ field: 'photos', message: 'Add at most 3 photos' }]))
      if (reviewsPosted.some((r) => r.vendorOrderId === vo.v.id && r.productId === body.productId)) return send(err(409, 'ALREADY_REVIEWED', 'You already reviewed this item.'))
      reviewsPosted.push({ vendorOrderId: vo.v.id, productId: body.productId })
      const p = PRODUCTS.find((x) => x.id === body.productId)
      return send(ok(fxReview(p, { id: 'rvw_fx_' + reviewsPosted.length, rating: body.rating, body: body.body || '', photos: body.photos || [], authorName: 'Reviewer' })))
    }
    if (key === 'POST /api/orders') {
      // Same validation order as the API; payments are switched off in the fixture, so a valid order gets the API's 503.
      const c = body.contact || {}, a = body.address || {}, details = []
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(c.email || user?.email || ''))) details.push({ field: 'email', message: 'Enter a valid email address' })
      if (!String(c.fullName || '').trim()) details.push({ field: 'fullName', message: 'Enter your full name' })
      if (!(body.items || []).length) details.push({ field: 'items', message: 'Your bag is empty' })
      if (!a.state) details.push({ field: 'state', message: 'Select a state' })
      if (!/^\d{5}(-\d{4})?$/.test(String(a.zip || ''))) details.push({ field: 'zip', message: 'Enter a valid ZIP code' })
      if (details.length) return send(invalid(details))
      { const rate = orderRateCheck(body); if (rate) return send(rate) }
      return send(err(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured.'))
    }

    // ---- Follows and Bazaar Day reminders (apps/api/src/routes/follows.ts); before Bazaar Days, which owns /api/bazaar-days/* ----
    // Media upload (multipart, so before the handlers below that read the body as JSON; the file itself is not kept).
    if (req.method === 'POST' && url.pathname === '/api/media') return send(ok({ url: `/uploads/fx-upload-${++seq}.jpg` }))
    // WP8 review photos: multipart too. Like the API: the buyer (or the order key) of a delivered order; a stored image URL back.
    if (key === 'POST /api/reviews/photos') {
      const field = (k) => (raw.match(new RegExp(`name="${k}"\\r\\n\\r\\n([^\\r]*)`)) || [])[1] || ''
      const vo = BUYER_ORDERS.flatMap((o) => o.vendorOrders.map((v) => ({ o, v }))).find((x) => x.v.id === field('vendorOrderId'))
      if (!vo) return send(err(404, 'NOT_FOUND', 'Order not found'))
      if (!((vo.o.buyerId && user?.id === vo.o.buyerId) || field('key') === vo.o._accessKey)) return send(err(403, 'FORBIDDEN', 'Only the buyer can review this order.'))
      if (!['delivered', 'picked_up'].includes(vo.v.status)) return send(err(409, 'NOT_DELIVERED', 'You can review this item once it has been delivered or picked up.'))
      return send(ok({ url: `${PRODUCTS[(++seq) % PRODUCTS.length].images[0]}#fx-review-${seq}`, type: 'image/jpeg', bytes: 1234 }))
    }
    // Seller shipping setup (apps/api/src/routes/shipping.ts); Shippo off unless a test calls api.setShipping().
    { const sh = handleShipping(req.method, url, body, user); if (sh) return send(sh) }
    // Chargebacks (apps/api/src/routes/disputes.ts, schema 0024). The busy scenario has one lost and one open dispute on the sample shop.
    { const all = () => scenario !== 'busy' ? [] : [
        { id: 'sdp_fx_lost', stripeDisputeId: 'dp_fx1', orderId: 'ord_fx_1001', vendorOrderId: BUSY_SELLER_ORDERS[0].id, shop: { id: blue.id, name: blue.name }, amountCents: 4200, transferredCents: 3990, recoveryCents: 3990, reason: 'fraudulent', status: 'lost', note: '', resolvedBy: null, resolvedAt: null, createdAt: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-12T10:00:00.000Z' },
        { id: 'sdp_fx_open', stripeDisputeId: 'dp_fx2', orderId: 'ord_fx_1002', vendorOrderId: BUSY_SELLER_ORDERS[1].id, shop: { id: blue.id, name: blue.name }, amountCents: 2800, transferredCents: 0, recoveryCents: 0, reason: 'product_not_received', status: 'open', note: '', resolvedBy: null, resolvedAt: null, createdAt: '2026-12-14T10:00:00.000Z', updatedAt: '2026-12-14T10:00:00.000Z' },
      ].map((d) => ({ ...d, ...(disputeEdits[d.id] || {}) }))
      if (req.method === 'GET' && url.pathname === '/api/admin/disputes') {
        if (!user || user.role !== 'admin') return send(err(403, 'FORBIDDEN', 'Staff only.'))
        const st = url.searchParams.get('status'), list = all()
        const lost = list.filter((d) => d.status === 'lost')
        return send(ok({ available: true, disputes: st ? list.filter((d) => d.status === st) : list, totals: { toRecoverCents: lost.reduce((a, d) => a + d.recoveryCents, 0), open: list.filter((d) => d.status === 'open').length, lost: lost.length } }))
      }
      const m = url.pathname.match(/^\/api\/admin\/disputes\/([^/]+)$/)
      if (req.method === 'PATCH' && m) {
        if (!user || user.role !== 'admin') return send(err(403, 'FORBIDDEN', 'Staff only.'))
        const d = all().find((x) => x.id === m[1]); if (!d) return send(err(404, 'NOT_FOUND', 'Dispute not found'))
        if (!['recovered', 'written_off'].includes(body?.status)) return send(err(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'status', message: 'Choose recovered or written off' }]))
        if (body.status === 'written_off' && !String(body.note || '').trim()) return send(err(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'note', message: 'Say why this amount is written off' }]))
        if (d.status !== 'lost') return send(err(409, 'INVALID_TRANSITION', 'Only a lost dispute can be resolved.'))
        disputeEdits[d.id] = { status: body.status, note: String(body.note || '').trim(), resolvedBy: user.email, resolvedAt: '2026-12-17T10:00:00.000Z' }
        return send(ok(all().find((x) => x.id === d.id)))
      }
      if (req.method === 'GET' && url.pathname === '/api/seller/disputes') {
        if (!user || user.role !== 'seller') return send(err(403, 'FORBIDDEN', 'Sellers only.'))
        const list = all()
        return send(ok({ available: true, payoutsHeld: list.some((d) => d.status === 'open' || d.status === 'lost'), disputes: list.map(({ id, vendorOrderId, amountCents, recoveryCents, reason, status, createdAt }) => ({ id, vendorOrderId, amountCents, recoveryCents, reason, status, createdAt })) }))
      }
    }
    // Marketplace Admin › Shipments (apps/api/src/routes/admin-shipments.ts).
    { const as = handleAdminShipments(req.method, url, user); if (as) return send(as) }
    // Shipping labels (apps/api/src/routes/labels.ts); the PDF is a tiny fake document.
    { const lb = handleLabels(req.method, url, body, user, (id) => (user?.role === 'seller' ? sellerOrders().find((o) => o.id === id) || null : null))
      if (lb?.pdf) { res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' }); return res.end('%PDF-1.4 fixture label\n%%EOF') }
      if (lb) return send(lb) }
    // Live booths, doorbell and push (apps/api/src/routes/live.ts); off unless a test calls api.setLive().
    { const approved = (slug) => SHOPS.find((s) => s.slug === slug && (adminShopEdits[s.id]?.status ?? s.status ?? 'approved') === 'approved') || null
      const lv = handleLive(req.method, url, user, approved, () => (user?.shopId ? SHOPS.find((s) => s.id === user.shopId) : null) || null)
      if (lv) return send([lv[0], lv[1]], lv[2] || {}) }
    const fl = handleFollows(req.method, url, user, (slug) => SHOPS.find((s) => s.slug === slug && (adminShopEdits[s.id]?.status ?? s.status ?? 'approved') === 'approved') || null); if (fl) return send(fl)

    // ---- Bazaar Days (apps/api/src/routes/bazaar-days.ts) ----
    const bz = handleBazaarDays(req.method, url, raw, user, () => currentShop().status === 'approved'); if (bz) return send(bz)

    // ---- Marketplace Admin data (orders, refunds, reports, reviews, audit, settings) ----
    const h3 = handle3b(req.method, url, raw, user?.email || 'anonymous'); if (h3) return send(h3)
    const am = path.match(/^\/api\/admin\/(sellers|products)\/([^/]+)$/)
    if (am && req.method === 'PATCH') {
      if (am[1] === 'sellers') {
        // S3: only an absent field means unchanged; a present featured must be true/false, a present status a listed value.
        if (body.featured !== undefined && typeof body.featured !== 'boolean') return send(invalid([{ field: 'featured', message: 'Must be true or false' }]))
        if (body.status !== undefined && !['approved', 'rejected', 'suspended', 'pending'].includes(body.status)) return send(invalid([{ field: 'status', message: 'Invalid status' }]))
        // review_shop: approving a submitted verification needs the digest the reviewer saw, else 409 (VBX_STALE).
        const shop = shopOf(am[2])
        if (body.status === 'approved' && shop && verificationOf(shop).status === 'submitted' && !(adminShopEdits[am[2]]?.status === 'approved') && body.verificationDigest !== digestOf(am[2]))
          return send(err(409, 'CONFLICT', 'The verification changed since it was shown. Reload and review it again.'))
        if (body.featured != null) adminShopEdits[am[2]] = { ...(adminShopEdits[am[2]] || {}), featured: body.featured }
        if (body.status) {
          if (!['approved', 'rejected', 'suspended', 'pending'].includes(body.status)) return send(invalid([{ field: 'status', message: 'Invalid status' }]))
          if (['rejected', 'suspended'].includes(body.status) && !String(body.reason || '').trim()) return send(invalid([{ field: 'reason', message: 'Give a reason the seller will see' }]))
          adminShopEdits[am[2]] = { ...(adminShopEdits[am[2]] || {}), status: body.status, statusReason: String(body.reason || '').trim() }
        }
        return send(ok(adminSellers().find((s) => s.id === am[2]) || {}))
      }
      if (body.status && !['published', 'removed'].includes(body.status)) return send(invalid([{ field: 'status', message: 'Invalid status' }]))
      if (body.status === 'removed' && !String(body.reason || '').trim()) return send(invalid([{ field: 'reason', message: 'Give a reason the seller will see' }]))
      adminProductEdits[am[2]] = { status: body.status, moderationReason: String(body.reason || '') }
      return send(ok(adminProducts().find((p) => p.id === am[2]) || {}))
    }

    // ---- Staff MFA enrollment (rules mirror routes/mfa.ts: body-only token, no-store, 5 wrong codes per token) ----
    if (path.startsWith('/api/admin/mfa/') && req.method === 'POST') {
      const reply = (r) => send(r, { 'Cache-Control': 'no-store' }), E = ENROLLMENT_FIXTURE
      const badToken = () => reply(err(400, 'INVALID_TOKEN', 'This enrollment token is invalid, expired or already used. Ask your Super Admin for a new one.'))
      if (url.search) return reply(err(400, 'TOKEN_IN_URL', 'Send the enrollment token in the request body, never in the URL.'))
      if (path === '/api/admin/mfa/begin') {
        if (body.token !== E.token || mfaEnrollment.begun) return badToken()
        mfaEnrollment.begun = true
        return reply([201, { data: { secret: E.secret, otpauthUri: `otpauth://totp/VoxBazaar:${E.email}?secret=${E.secret}&issuer=VoxBazaar&algorithm=SHA1&digits=6&period=30` }, meta: {} }])
      }
      if (path === '/api/admin/mfa/confirm') {
        if (!/^[0-9]{6}$/.test(String(body.code))) return reply(invalid([{ field: 'code', message: 'Enter the 6-digit code from your authenticator app' }]))
        if (mfaEnrollment.wrong >= 5) return reply(err(429, 'RATE_LIMITED', 'Too many attempts. Please wait 15 minutes and try again.'))
        if (body.token !== E.token || !mfaEnrollment.begun || mfaEnrollment.confirmed) return badToken()
        if (body.code !== E.code) { mfaEnrollment.wrong++; return reply(invalid([{ field: 'code', message: 'That code is not valid. Check your authenticator app and try again.' }])) }
        mfaEnrollment.confirmed = true
        return reply([201, { data: { enrolled: true }, meta: {} }])
      }
    }

    // ---- Staff accounts (rules mirror routes/admin.ts on feature/h3-*; enrollment tokens are synthetic) ----
    const reasonOk = (r) => { const n = Array.from(String(r ?? '').trim()).length; return n >= 5 && n <= 500 }
    const conflict = (reason, field) => send(err(409, 'ACCOUNT_CONFLICT', reason === 'ACCOUNT_DISABLED' ? 'This account is disabled. Re-enable it in Users before giving it staff access.' : CONFLICT_MESSAGES[reason],
      [{ field, message: CONFLICT_MESSAGES[reason] || 'This account is disabled.', reason }]))
    if (key === 'POST /api/admin/staff') {
      const e = String(body.email || '').trim().toLowerCase(), existing = ACCOUNTS[e], details = []
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) details.push({ field: 'email', message: 'Enter a valid email' })
      if (!['super_admin', 'support', 'moderator'].includes(body.staffRole)) details.push({ field: 'staffRole', message: 'Choose a role' })
      if (existing?.role === 'seller') details.push({ field: 'email', message: 'This email belongs to a seller. Use a separate staff email.' })
      if (existing && !reasonOk(body.reason)) details.push({ field: 'reason', message: 'A valid reason (5–500 characters) is required.' })
      if (!existing && !String(body.fullName || '').trim()) details.push({ field: 'fullName', message: 'Enter a name' })
      if (!existing && !(String(body.password || '').length >= 8)) details.push({ field: 'password', message: 'Temporary password: 8+ characters with a letter and a number' })
      if (details.length) return send(invalid(details))
      if (existing && existing.status !== 'active') return conflict('ACCOUNT_DISABLED', 'email')
      const c = takeConflict(); if (c) return conflict(c, c === 'IS_SELLER' ? 'email' : 'staffRole')
      const token = `fixture-enrollment-token-${++enrollSeq}-not-a-secret`
      const dto = existing ? { ...userDto(e), role: 'admin', staffRole: body.staffRole } : { id: 'usr_fx_new_' + enrollSeq, email: e, fullName: String(body.fullName).trim(), role: 'admin', staffRole: body.staffRole, shopId: null, status: 'active' }
      return send([201, { data: { ...dto, enrollmentToken: token }, meta: {} }], { 'Cache-Control': 'no-store' })
    }
    const um = path.match(/^\/api\/admin\/users\/([^/]+)$/)
    if (um && req.method === 'PATCH') {
      if (!reasonOk(body.reason)) return send(invalid([{ field: 'reason', message: 'A valid reason (5–500 characters) is required.' }]))
      const [email, a] = Object.entries(ACCOUNTS).find(([, x]) => x.id === um[1]) || []
      if (!a) return send(err(404, 'NOT_FOUND', 'User not found'))
      if (body.staffRole && a.status !== 'active') return conflict('ACCOUNT_DISABLED', 'staffRole')
      const c = takeConflict(); if (c) return send(err(409, 'ACCOUNT_CONFLICT', 'This account change is not allowed.', [{ field: body.staffRole !== undefined ? 'staffRole' : 'status', message: 'This account change is not allowed.', reason: c }]))
      return send(ok({ ...userDto(email), ...(body.status ? { status: body.status } : {}), ...(body.staffRole !== undefined ? { staffRole: body.staffRole } : {}) }))
    }
    if (key === 'PUT /api/seller/verification') {
      // submit_verification refuses once the details are verified (VBX_ALREADY_VERIFIED → 409).
      if (verifiedOnSubmit) { verificationStatus = 'verified'; return send(err(409, 'CONFLICT', 'Your details are already verified. Contact support to change verified details.')) }
      verificationStatus = 'submitted'
      return send(ok({ status: 'submitted', submittedAt: new Date().toISOString(), businessType: body.businessType, legalName: body.legalName, businessName: body.businessName || '', phone: body.phone, city: body.city, state: body.state, homeBased: !!body.homeBased }))
    }

    // ---- My Shop Dashboard writes (rules mirror routes/seller.ts at 95cfbf4) ----
    if (key === 'PUT /api/seller/shipping') {
      const details = [], [a, z] = body.processingDays || []
      if (!Number.isInteger(body.flatRateCents) || body.flatRateCents < 0 || body.flatRateCents > 100000) details.push({ field: 'flatRateCents', message: 'Enter a shipping rate' })
      if (body.freeOverCents != null && (!Number.isInteger(body.freeOverCents) || body.freeOverCents < 0)) details.push({ field: 'freeOverCents', message: 'Enter a valid amount' })
      if (!(a >= 1 && z >= a && z <= 60)) details.push({ field: 'processingDays', message: 'Enter a valid processing range' })
      if (details.length) return send(invalid(details))
      shippingEdit = { flatRateCents: body.flatRateCents, freeOverCents: body.freeOverCents ?? null, pickup: !!body.pickup, processingDays: [a, z] }
      return send(ok(shippingEdit))
    }
    // Live store hours (rules mirror apps/api/src/lib/store-hours.ts validateStoreHours).
    if (key === 'PUT /api/seller/store-hours') {
      const details = [], TIME = /^([01]\d|2[0-3]):(00|30)$/, ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu']
      const tz = body.timeZone ?? 'America/New_York', weekly = Array.isArray(body.weekly) ? body.weekly : null
      if (!ZONES.includes(tz)) details.push({ field: 'timeZone', message: 'Choose a US time zone' })
      if (!weekly) details.push({ field: 'weekly', message: 'Send your weekly hours as a list' })
      ;(weekly || []).forEach((w, i) => {
        if (!w || !Number.isInteger(w.day) || w.day < 0 || w.day > 6) return details.push({ field: `weekly.${i}.day`, message: 'Choose a day of the week' })
        if (!TIME.test(String(w.opens))) return details.push({ field: `weekly.${i}.opens`, message: 'Use a time on the hour or half hour' })
        if (!TIME.test(String(w.closes))) return details.push({ field: `weekly.${i}.closes`, message: 'Use a time on the hour or half hour' })
        if (w.closes <= w.opens) details.push({ field: `weekly.${i}.closes`, message: 'Closing time must be after opening time' })
      })
      // Days off: kept when the body has none, like the API; ended ones dropped.
      const DATE = /^\d{4}-\d{2}-\d{2}$/, today = fxToday(tz), current = storeHoursEdit?.closures || []
      const closures = body.closures === undefined ? current : Array.isArray(body.closures) ? body.closures : (details.push({ field: 'closures', message: 'Send your days off as a list' }), [])
      closures.forEach((c, i) => {
        if (!c || !DATE.test(String(c.start))) return details.push({ field: `closures.${i}.start`, message: 'Choose the first day you’re closed' })
        if (!DATE.test(String(c.end))) return details.push({ field: `closures.${i}.end`, message: 'Choose the last day you’re closed' })
        if (c.end < c.start) return details.push({ field: `closures.${i}.end`, message: 'The last day must be on or after the first day' })
        if ((Date.parse(c.end) - Date.parse(c.start)) / 86400e3 + 1 > 60) return details.push({ field: `closures.${i}.end`, message: 'Days off can last up to 60 days' })
        if (String(c.note ?? '').trim().length > 80) return details.push({ field: `closures.${i}.note`, message: 'Keep the note under 80 characters' })
      })
      if (details.length) return send(invalid(details))
      storeHoursEdit = { timeZone: tz, weekly: weekly.map((w) => ({ day: w.day, opens: w.opens, closes: w.closes })).sort((a, b) => a.day - b.day || (a.opens < b.opens ? -1 : 1)),
        closures: closures.filter((c) => c.end >= today).map((c) => ({ start: c.start, end: c.end, note: String(c.note ?? '').trim() })).sort((a, b) => (a.start < b.start ? -1 : 1)) }
      return send(ok({ ...storeHoursEdit, ...fxHoursStatus(storeHoursEdit) }))
    }
    if (key === 'PUT /api/seller/shop') {
      const details = [], slug = String(body.slug || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
      if (!String(body.name || '').trim()) details.push({ field: 'name', message: 'Shop name is required' })
      if (slug.length < 3 || slug.length > 50) details.push({ field: 'slug', message: 'Shop URL must be 3–50 characters' })
      else if (SHOPS.some((x) => x.slug === slug && x.id !== blue.id)) details.push({ field: 'slug', message: 'This shop URL is already taken' })
      if (body.brandColor && !/^#[0-9a-fA-F]{6}$/.test(body.brandColor)) details.push({ field: 'brandColor', message: 'Use a hex color like #1B63E0' })
      for (const k of ['website', 'instagram']) if (body[k] && !/^https:[/][/]/.test(body[k])) details.push({ field: k, message: 'Use a full https:// link' })
      if (details.length) return send(invalid(details))
      shopEdit = { ...(shopEdit || {}), name: body.name, slug, tagline: body.tagline, category: body.category, story: body.story, city: body.city, state: body.state, brandColor: body.brandColor, logo: body.logo, cover: body.cover, instagram: body.instagram, website: body.website, policies: body.policies }
      return send(ok(currentShop()))
    }
    // Seller plan (apps/api/src/routes/subscriptions.ts): Stripe is "configured" here; checkout returns a fake Stripe URL.
    if (key === 'POST /api/seller/subscription/starter') { planEdit = 'starter'; return send(ok(fxPlan())) }
    if (key === 'POST /api/seller/subscription/checkout') return send(ok({ url: 'https://checkout.stripe.com/c/pay/cs_test_fixture' }))
    if (key === 'POST /api/seller/subscription/portal') return send(err(409, 'NO_BILLING_ACCOUNT', 'No billing account yet.'))
    if (key === 'POST /api/seller/payouts/onboarding') { payoutOverride = 'active'; return send(ok({ url: null })) }
    const pm = path.match(/^\/api\/seller\/(products|orders)(?:\/([^/]+))?$/)
    if (pm && req.method !== 'GET') {
      if (pm[1] === 'products') {
        if (req.method === 'DELETE') { sellerEdits = sellerList().filter((p) => p.id !== pm[2]); return send(ok({ deleted: true })) }
        lastProductBody = body
        const list = sellerList(), id = pm[2] || 'prd_new_' + (++seq), prev = list.find((p) => p.id === id)
        if (pm[2] && !prev) return send(err(404, 'NOT_FOUND', 'Product not found'))
        const details = [!String(body.title || '').trim() && { field: 'title', message: 'Title is required (max 140 characters)' }, !body.category && { field: 'category', message: 'Choose a category' },
          !(Number.isInteger(body.priceCents) && body.priceCents >= 100) && { field: 'priceCents', message: 'Price must be between $1.00 and $100,000' }].filter(Boolean)
        // Like the API at 95cfbf4: updates must carry the version they were based on (ISO 8601 with milliseconds).
        // Like apps/api/src/lib/listing-rules.ts: publishing needs 3 photos; a listing already published with fewer keeps them.
        const photoCount = Array.isArray(body.images) ? body.images.length : 0, had = prev?.status === 'published' ? (prev.images || []).length : 0
        if (body.status === 'published' && photoCount > 0 && photoCount < (had ? Math.min(3, had) : 3))
          details.push({ field: 'images', message: `Add at least 3 photos to publish (you have ${photoCount}). You can save it as a draft for now.` })
        if (pm[2] && !(typeof body.updatedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.updatedAt))) details.push({ field: 'updatedAt', message: 'Reload the listing, then save again. Updates must include the listing’s updatedAt.' })
        if (details.length) return send(invalid(details))
        if (pm[2] && body.updatedAt !== versionOf(prev)) return send(err(409, 'PRODUCT_CHANGED', 'This listing changed since you opened it, for example an item sold. Reload it to see the current stock, then save again.'))
        const { updatedAt, id: _ignored, ...fields } = body
        const saved = { ...(prev || { createdAt: '2026-11-03T10:00:00.000Z', ratingAvg: null, ratingCount: 0, moderationReason: null, featured: false, dimensions: '', videoUrl: '' }), ...fields, id, slug: prev?.slug || 'new-item-' + seq, shopId: blue.id,
          tags: ['handmade', ...(body.vintage ? ['vintage'] : []), ...(body.madeToOrder ? ['made-to-order'] : [])], status: body.status === 'published' ? 'published' : 'draft' }
        sellerEdits = [saved, ...list.filter((p) => p.id !== id)]; bump(id)
        return send(ok(withVersion(saved)))
      }
      const o = sellerOrders().find((x) => x.id === pm[2]); if (!o) return send(err(404, 'NOT_FOUND', 'Order not found'))
      let history = o.history
      if (body.status && body.status !== o.status) {
        if (!(FLOW[o.status] || []).includes(body.status)) return send(err(409, 'INVALID_TRANSITION', `This order can’t be changed from ${o.status} to ${body.status}.`))
        if (body.status === 'shipped' && !(body.carrier && body.tracking)) return send(invalid([{ field: 'tracking', message: 'Add carrier and tracking number before marking as shipped' }]))
        history = [...history, { status: body.status, at: new Date().toISOString() }]
      }
      orderEdits[o.id] = { status: body.status || o.status, carrier: body.carrier || o.carrier, tracking: body.tracking || o.tracking, history }
      const { buyer, shipTo, ...vendorOrder } = { ...o, ...orderEdits[o.id] }
      return send(ok(vendorOrder))
    }

    // ---- Reads ----
    const m = path.match(/^\/api\/(products|shops|seller\/products)\/([^/]+)$/)
    if (req.method === 'GET' && m) {
      if (m[1] === 'products') {
        const p = PRODUCTS.find((x) => x.slug === decodeURIComponent(m[2])); if (!p) return send(err(404, 'NOT_FOUND', 'Product not found'))
        const s = shopOf(p.shopId)
        return send(ok({ product: listing(p), shop: publicShop(s), more: PRODUCTS.filter((x) => x.shopId === s.id && x.id !== p.id).slice(0, 4).map(listing), similar: PRODUCTS.filter((x) => x.category === p.category && x.shopId !== s.id).slice(0, 4).map(listing), reviews: p.id === PRODUCTS[0].id ? [fxReview(p)] : [] }))
      }
      if (m[1] === 'shops') {
        const s = SHOPS.find((x) => x.slug === decodeURIComponent(m[2])); if (!s) return send(err(404, 'NOT_FOUND', 'Shop not found'))
        // Days off: Seller A's booth shows the ones saved in this run. Booth pages are cached by the web server for 60 s,
        // so the browser tests read two fixed samples instead: Lone Star Leather is off today, Potomac Glassworks in 10 days.
        const sample = { 'lone-star-leather': [{ start: fxToday(), end: fxToday(), note: 'Craft fair trip' }], 'potomac-glassworks': [{ start: fxDate(10), end: fxDate(12), note: '' }] }[s.slug]
        const hours = sample ? fxHoursStatus({ timeZone: 'America/New_York', closures: sample }) : s.id === blue.id && storeHoursEdit ? fxHoursStatus(storeHoursEdit) : {}
        return send(ok({ shop: { ...publicShop(s), ...hours }, products: PRODUCTS.filter((x) => x.shopId === s.id).map(listing), reviews: [], bazaarDays: shopBazaarDays(s.id, s.slug) }))
      }
      const p = sellerList().find((x) => x.id === m[2])
      return send(p ? ok(withVersion(p)) : err(404, 'NOT_FOUND', 'Product not found'))
    }
    const clearMatch = key.match(/^POST \/api\/admin\/stripe\/connect-reviews\/([^/]+)\/clear$/)
    if (clearMatch) {
      const shopId = decodeURIComponent(clearMatch[1])
      if (Array.from(String(body.reason ?? '')).length > 300) return send(invalid([{ field: 'reason', message: 'Keep the reason under 300 characters' }]))
      if (shopId !== 'shp_fx_vain' || connectCleared.includes(shopId)) return send(err(409, 'CONNECT_CLEAR_NOT_ALLOWED', 'Only a setup that Stripe refused (HTTP 400, 401, 403 or 404) can be cleared.'))
      connectCleared.push(shopId)
      return send(ok({ shopId, cleared: true }))
    }
    if (key === 'GET /api/products') return send(products(q))
    const routes = {
      'GET /api/categories': () => cats(),
      'GET /api/home': () => ({ banner: { enabled: false, title: '', body: '', linkText: '', linkUrl: '' }, featuredShops: SHOPS.filter((s) => s.founding).map(publicShop), featuredProducts: [], states: US_STATES, images: {}, proof: fxProof() }),
      'GET /api/site-images': () => ({ images: {} }),
      // Marketplace Admin › Site images: every slot, none replaced (same shape as the API's slotView).
      'GET /api/admin/site-images': () => SITE_IMAGE_SLOTS.map((s) => ({ key: s.key, section: s.section, label: s.label, description: s.description, aspect: s.aspect, aspectLabel: s.aspectLabel, minWidth: s.minWidth, variantWidths: s.variantWidths, fallback: s.fallback, image: null })),
      'GET /api/shops': () => SHOPS.filter((s) => !q.get('state') || s.state === q.get('state')).map(publicShop),
      'POST /api/checkout/quote': () => quote(body),
      'GET /api/messages/threads': () => [],
      'GET /api/seller/dashboard': () => dashboard(),
      'GET /api/seller/products': () => sellerList().map(withVersion),
      'GET /api/seller/shop': () => currentShop(),
      'GET /api/seller/orders': () => sellerOrders(),
      'GET /api/seller/shipping': () => currentShipping(),
      'GET /api/search/suggest': () => { const t = (q.get('q') || '').toLowerCase(); return { query: q.get('q') || '', products: t.length < 2 ? [] : PRODUCTS.filter((p) => p.title.toLowerCase().includes(t)).slice(0, 5).map((p) => ({ slug: p.slug, title: p.title, image: p.images?.[0] || '', fromPriceCents: p.priceCents, shopName: '' })),
        shops: t.length < 2 ? [] : SHOPS.filter((s) => s.name.toLowerCase().includes(t)).slice(0, 3).map((s) => ({ slug: s.slug, name: s.name, city: s.city, state: s.state, logo: '' })), categories: [] } },
      'GET /api/admin/stripe/status': () => ({ mode: 'test', accountId: 'acct_fixture', accountName: 'Voxlumedia (test)', checkedWithStripe: true, ready: true,
        checks: [{ key: 'secretKey', label: 'Secret key (Railway)', ok: true, detail: 'Test mode key.' }, { key: 'tax', label: 'Stripe Tax', ok: false, detail: 'Off (STRIPE_TAX_ENABLED). State rates are used.' }] }),
      // A payout setup Stripe refused (Accounts v1, 2026-12-24) and one still waiting for an answer.
      'GET /api/admin/stripe/connect-reviews': () => ({ available: true, errorDetails: true, clearAvailable: true, reviews: [
        { shopId: 'shp_fx_vain', shopName: 'Vain Luxuries', shopSlug: 'vain-luxuries', state: 'needs_reconciliation', retryPolicy: 'review', reason: 'Stripe refused the request.',
          lastErrorCode: 'PROVIDER_VALIDATION_REVIEW', providerHttpStatus: 400, attempts: 1, firstAttemptAt: '2026-12-24T01:00:00.000Z', updatedAt: '2026-12-24T01:00:05.000Z', nextAttemptAt: null, accountId: null,
          providerError: { type: 'invalid_request_error', code: null, param: null, message: 'Stripe no longer recommends Accounts v1 for new Connect integrations. Create connected accounts with POST /v2/core/accounts instead.', requestId: 'req_6kaZm6zEJ3w31E' },
          clearable: true, clearBlocked: null },
        { shopId: 'shp_fx_wait', shopName: 'Marsh & Kiln', shopSlug: 'marsh-and-kiln', state: 'needs_reconciliation', retryPolicy: 'review', reason: 'No answer from Stripe yet; the result must be confirmed.',
          lastErrorCode: 'ACCOUNT_OUTCOME_UNCERTAIN', providerHttpStatus: null, attempts: 2, firstAttemptAt: '2026-12-23T10:00:00.000Z', updatedAt: '2026-12-23T10:05:00.000Z', nextAttemptAt: null, accountId: null, providerError: null,
          clearable: false, clearBlocked: 'This setup was tried more than once, so Stripe may have an account; it must be checked by the database team.' }].filter((r) => !connectCleared.includes(r.shopId)) }),
      'GET /api/seller/subscription': () => fxPlan(),
      'GET /api/seller/store-hours': () => { const h = storeHoursEdit || { timeZone: 'America/New_York', weekly: [], closures: [] }; return { ...h, ...fxHoursStatus(h) } },
      // Fixed sample: the first two shops are open now, the next two open later today.
      'GET /api/store-hours/today': () => SHOPS.slice(0, 4).map((s, i) => ({ shop: { id: s.id, slug: s.slug, name: s.name, city: s.city, state: s.state, logo: s.logo || null },
        openNow: i < 2, hoursToday: ['9 AM – 1 PM ET', '10 AM – 3 PM ET', '2 PM – 6 PM ET', '5 PM – 8 PM ET'][i], opensNext: i < 2 ? null : ['2 PM ET', '5 PM ET'][i - 2] })),
      'GET /api/seller/payouts': () => payouts(),
      'GET /api/seller/verification': () => (verificationStatus === 'not_started' ? { status: 'not_started' } : { status: verificationStatus, businessType: 'individual', homeBased: true, submittedAt: '2026-10-01T00:00:00Z' }),
      'GET /api/seller/reviews': () => [],
      'GET /api/admin/stats': () => adminStats(user),
      'GET /api/admin/sellers': () => adminSellers(user),
      'GET /api/admin/products': () => adminProducts(),
      'GET /api/admin/users': () => Object.entries(ACCOUNTS).map(([email]) => ({ ...userDto(email), shopName: null, orderCount: BUYER_ORDERS.filter((o) => o.email === email).length, createdAt: '2026-10-01T00:00:00Z' })),
      'GET /api/admin/categories': () => cats().map((c, i) => ({ ...c, position: i })),
      'GET /api/admin/finance': () => ({ gmvCents: 0, shippingCents: 0, taxCents: 0, feesCents: 0, payableCents: 0, pendingPayoutCents: 0, refundsCents: 0, orders: 0, byMonth: [], byShop: [] }),
    }
    const h = routes[key]
    if (!h) return send(err(req.method === 'GET' ? 404 : 405, 'NOT_FOUND', `Not available in the test fixture: ${key}`))
    return send(ok(h()))
  }

  const servers = []
  let listeningPort = port
  const listening = Promise.all((port === 0 ? ['127.0.0.1'] : ['127.0.0.1', '::1']).map((host) => new Promise((resolve, reject) => {
    const s = http.createServer(handler)
    s.once('error', (e) => (host === '::1' && (e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT') ? resolve() : reject(e)))
    s.listen(port, host, () => { listeningPort = s.address().port; servers.push(s); resolve() })
  })))

  // In-process controls for the tests (nothing here is reachable over HTTP).
  return {
    ready: listening,
    get url() { return port === 0 ? `http://127.0.0.1:${listeningPort}` : `http://localhost:${port}` },
    close: () => Promise.all(servers.map((s) => new Promise((r) => { s.closeAllConnections?.(); s.close(r) }))),
    reset: (s) => { reset(s); captchaKey = null; resetAvailable = false; noLocation.clear(); role = null; access.clear(); refresh.clear(); requests.length = 0; for (const k in stats) stats[k] = 0 },
    setRole: (r) => { role = r || null },
    /** Test hook: turn the sign-in security check on with this public site key (null turns it off; reset turns it off). */
    setCaptcha: (siteKey) => { captchaKey = siteKey || null },
    /** Test hook: password-reset emails available (reset turns it off). */
    setPasswordReset: (on) => { resetAvailable = !!on },
    /** The next request matching method + path prefix fails with this error; apply=true lets it take effect first. */
    failNext: (method, pathPrefix, status, code, message, apply = false) => failNext.push({ method, path: pathPrefix, status, code, message, apply }),
    sell: (id) => { const list = sellerList(); sellerEdits = list.map((x) => (x.id === id ? { ...x, stock: Math.max(0, (x.stock ?? 1) - 1) } : x)); bump(id); return sellerEdits.find((x) => x.id === id) },
    product: (id) => { const p = sellerList().find((x) => x.id === id); return p && withVersion(p) },
    setNoVersion: (on) => { noVersion = !!on },
    /** H3: the seller resubmits, so the digest a reviewer already loaded becomes stale. */
    /** Test hook: a shop from the quick signup with no city/state yet (boothProfileMissing gains 'location'). */
    /** Test hook: live booths and push (see live.mjs setLive). */
    setLive: (opts) => setLive(opts),
    /** Test hook: seller shipping setup (see shipping.mjs setShipping). */
    setShipping: (opts) => setShipping(opts),
    shippingState: () => shippingState(),
    liveRings: () => liveRings(),
    clearLocation: (shopId) => { noLocation.add(shopId) },
    changeVerification: (shopId) => { digestVersions[shopId] = (digestVersions[shopId] || 0) + 1 },
    digestOf: (shopId) => digestOf(shopId),
    /** H3: the next staff promotion fails with 409 ACCOUNT_CONFLICT and details[].reason. */
    conflictNext: (reason) => { conflictNext = reason },
    /** H3: seller verification page state; verifiedOnSubmit makes the next submission hit "already verified". */
    setVerification: (status, { verifiedOnSubmit: v = false } = {}) => { verificationStatus = status; verifiedOnSubmit = v },
    setPayout: (s) => { payoutOverride = s || null },
    lastProductBody: () => lastProductBody,
    expireAccessTokens: () => { for (const a of access.values()) a.expired = true },
    revokeRefreshTokens: () => { for (const r of refresh.values()) r.revoked = true },
    stats,
    requests: (filter = () => true) => requests.filter(filter),
    clearRequests: () => { requests.length = 0 },
  }
}
