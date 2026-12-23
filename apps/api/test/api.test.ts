// End-to-end API tests against a real Postgres database.
// Separately approved LOCAL disposable targets only. Skipped by default; never resets/seeds/migrates.
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import { assertLocalDatabaseWrite, verifyDisposableConnection } from '../db/safety'
import { loadMigrations, pendingMigrations } from '../db/migration-plan'
import { isAbsolute, relative, resolve } from 'node:path'
import { totp } from './helpers/totp'

describe.skipIf(process.env.RUN_DATABASE_INTEGRATION !== 'true')('Explicitly approved local PostgreSQL integration', () => {
let seedAccounts: {id:string;email:string;password:string}[] = []
// Staff need a second factor (0008-0013). The operator issues one enrollment token per synthetic staff account
// (operator_issue_staff_enrollment, as vb_migrator; docs/database/migrations/OPERATOR_STEPS_0008_0013.md) into a private
// JSON file { "<user id>": "<token>" } outside the repository. The suite enrols through the API (H2 routes) and keeps
// the returned TOTP secrets in memory only.
const staffSecrets = new Map<string, string>()
const staffSessions = new Map<string, string>() // user id -> access token
const staffTokens = new Map<string, string>()   // access token -> staff session token
const privateFile = (file: string, what: string) => {
  const rel = relative(resolve(import.meta.dir, '../../..'), resolve(file))
  if (!isAbsolute(file) || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error(`A private ${what} file outside the repository is required`)
  return file
}

let handle: (req: Request) => Promise<Response>
const originalFetch = globalThis.fetch
let externalHttpAttempts = 0
beforeAll(async () => {
  const target = assertLocalDatabaseWrite(process.env, 'integration')
  const file = process.env.SEED_CREDENTIALS_FILE || ''
  const rel = relative(resolve(import.meta.dir, '../../..'), resolve(file))
  if (!isAbsolute(file) || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error('A private seed credentials file outside the repository is required')
  seedAccounts = await Bun.file(file).json()
  process.env.ALLOW_UNPAID_TEST_ORDERS = 'true' // Explicit opt-in for this suite's no-charge test fixtures.
  const { sql } = await import('../src/lib/db')
  await verifyDisposableConnection(sql, target)
  const history = await sql`select id, name, sha256 from voxbazaar.schema_migrations order by id`
  if (pendingMigrations(await loadMigrations(), [...history]).length) throw new Error('Integration requires pre-applied verified migrations')
  // These in-process API tests must never call an external payment/email/storage provider.
  globalThis.fetch = (async () => { externalHttpAttempts++; throw new Error('External HTTP forbidden in local database tests') }) as unknown as typeof fetch
  handle = (await import('../src/index')).handle
  const enrollment: Record<string, string> = await Bun.file(privateFile(process.env.STAFF_ENROLLMENT_FILE || '', 'staff enrollment')).json()
  for (const [id, token] of Object.entries(enrollment)) {
    if (!seedAccounts.some(u => u.id === id)) throw new Error('Enrollment for an unknown synthetic account')
    const begun = await call('POST', '/api/admin/mfa/begin', { token })
    if (begun.status !== 201 || typeof begun.data?.secret !== 'string') throw new Error('Staff enrollment begin failed: ' + begun.status)
    // The previous 30-second step: sign-in then uses the current one, which totp_match accepts only after it.
    const confirmed = await call('POST', '/api/admin/mfa/confirm', { token, code: totp(begun.data.secret, -1) })
    if (confirmed.status !== 201 || confirmed.data?.enrolled !== true) throw new Error('Staff enrollment confirm failed: ' + confirmed.status)
    staffSecrets.set(id, begun.data.secret)
  }
})

afterAll(() => {
  globalThis.fetch = originalFetch
  expect(externalHttpAttempts).toBe(0)
})

async function call(method: string, path: string, body?: any, token?: string, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra }
  if (token) headers.Authorization = `Bearer ${token}`
  if (token && staffTokens.has(token) && !('x-staff-token' in headers)) headers['x-staff-token'] = staffTokens.get(token)!
  let payload: any
  if (body instanceof FormData) payload = body
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
  const res = await handle(new Request('http://test' + path, { method, headers, body: payload }))
  const json: any = await res.json()
  return { status: res.status, data: json.data, meta: json.meta, error: json.error, cookie: res.headers.get('set-cookie') }
}
const loginFixture = async (id: string) => { const user = seedAccounts.find(u => u.id === id); if (!user) throw new Error('Missing synthetic account'); return staffSecrets.has(id) ? staffLogin(id, user) : login(user.email, user.password) }
// Password + current TOTP code + staff session token. One sign-in per staff account per run: a code step is accepted once.
const staffLogin = async (id: string, user: { email: string; password: string }) => {
  if (staffSessions.has(id)) return staffSessions.get(id)!
  expect((await call('POST', '/api/auth/login', { email: user.email, password: user.password })).error?.code).toBe('STAFF_MFA_REQUIRED')
  const r = await call('POST', '/api/auth/login', { email: user.email, password: user.password, totp: totp(staffSecrets.get(id)!), client: 'mobile' })
  expect(r.status).toBe(200); expect(typeof r.data.staffToken).toBe('string')
  staffSessions.set(id, r.data.accessToken); staffTokens.set(r.data.accessToken, r.data.staffToken)
  return r.data.accessToken as string
}
const login = async (email: string, password: string) => { const r = await call('POST', '/api/auth/login', { email, password }); expect(r.status).toBe(200); return r.data.accessToken as string }

const state: any = {}

describe('catalog', () => {
  test('health, categories, listing filters, product detail, shop', async () => {
    expect((await call('GET', '/api/health')).data.ok).toBe(true)
    const cats = await call('GET', '/api/categories')
    expect(cats.data.map((c: any) => c.slug)).toEqual(['home-living', 'kitchen-dining', 'jewelry-accessories', 'art-decor'])
    const all = await call('GET', '/api/products?limit=60')
    expect(all.meta.total).toBe(30)
    const pers = await call('GET', '/api/products?tags=personalized')
    expect(pers.data.every((p: any) => p.personalization)).toBe(true)
    const va = await call('GET', '/api/products?state=VA')
    expect(va.data.every((p: any) => p.shop.state === 'VA')).toBe(true)
    const search = await call('GET', '/api/products?q=walnut')
    expect(search.data.length).toBeGreaterThan(0)
    const cheap = await call('GET', '/api/products?sort=price-asc&limit=60')
    expect(cheap.data[0].fromPriceCents).toBeLessThanOrEqual(cheap.data[1].fromPriceCents)
    const d = await call('GET', '/api/products/speckled-stoneware-mug')
    expect(d.data.product.variants.options.length).toBe(3)
    expect(d.data.shop.ownerId).toBeUndefined()
    expect(d.data.shop.verified).toBe(true)
    const shop = await call('GET', '/api/shops/blue-ridge-clayworks')
    expect(shop.data.products.length).toBe(6)
    expect((await call('GET', '/api/products/nope')).status).toBe(404)
    const home = await call('GET', '/api/home')
    expect(home.data.featuredShops.length).toBeGreaterThan(0)
    // Social proof is real data: counts match the catalog, and quotes are verified, 4+ stars, with short names.
    const proof = home.data.proof
    const makers = await call('GET', '/api/shops')
    expect(proof.makers).toBe(Array.isArray(makers.data) ? makers.data.length : makers.data.items.length)
    expect(proof.listings).toBe((await call('GET', '/api/products?limit=1')).meta.total)
    expect(proof.states).toBeGreaterThan(0)
    expect(proof.reviews.length).toBeLessThanOrEqual(3)
    for (const r of proof.reviews) { expect(r.rating).toBeGreaterThanOrEqual(4); expect(r.authorName).toMatch(/^\S+( \S\.)?$/) }
    if (proof.reviewCount === 0) expect(proof.averageRating).toBeNull()
  })
})

describe('auth', () => {
  test('register, duplicate, bad login, refresh rotation, logout', async () => {
    const r = await call('POST', '/api/auth/register', { fullName: 'Jane Parker', email: 'jane@example.com', password: 'Handmade2026' })
    expect(r.status).toBe(200)
    expect(r.data.user.role).toBe('buyer')
    expect(r.cookie).toContain('vb_refresh=')
    state.jane = r.data.accessToken
    expect((await call('POST', '/api/auth/register', { fullName: 'J', email: 'jane@example.com', password: 'Handmade2026' })).error.details[0].field).toBe('email')
    expect((await call('POST', '/api/auth/register', { fullName: 'J', email: 'x@example.com', password: 'short' })).status).toBe(422)
    expect((await call('POST', '/api/auth/login', { email: 'jane@example.com', password: 'wrong-pass1' })).status).toBe(401)
    const m = await call('POST', '/api/auth/login', { email: 'jane@example.com', password: 'Handmade2026', client: 'mobile' })
    expect(m.data.refreshToken).toBeTruthy()
    const ref = await call('POST', '/api/auth/refresh', { refreshToken: m.data.refreshToken })
    expect(ref.data.accessToken).toBeTruthy()
    expect((await call('POST', '/api/auth/refresh', { refreshToken: m.data.refreshToken })).status).toBe(401) // rotated
    const me = await call('GET', '/api/auth/me', undefined, ref.data.accessToken)
    expect(me.data.email).toBe('jane@example.com')
    expect((await call('GET', '/api/auth/me', undefined, 'garbage')).status).toBe(401)
  })
})

describe('checkout', () => {
  const items = [
    { productId: 'prd_002', variant: 'Oatmeal', quantity: 2 },
    { productId: 'prd_008', personalization: 'The Parkers 2026', quantity: 1 },
  ]
  test('quote splits per shop, validates variants and personalization', async () => {
    const q = await call('POST', '/api/checkout/quote', { items, destination: { state: 'VA', zip: '22314' } })
    expect(q.data.shops.length).toBe(2)
    expect(q.data.errors.length).toBe(0)
    const sum = q.data.shops.reduce((a: number, s: any) => a + s.totalCents, 0)
    expect(q.data.totalCents).toBe(sum)
    expect(q.data.taxCents).toBeGreaterThan(0)
    const bad = await call('POST', '/api/checkout/quote', { items: [{ productId: 'prd_002', quantity: 1 }, { productId: 'prd_008', quantity: 1 }] })
    expect(bad.data.errors.length).toBe(2)
    const pickup = await call('POST', '/api/checkout/quote', { items, delivery: { shp_blueridge: 'pickup' } })
    expect(pickup.data.shops.find((s: any) => s.shopId === 'shp_blueridge').shippingCents).toBe(0)
    expect(pickup.data.taxEstimated).toBe(true)
  })

  test('order: validation, creation, stock, guest access', async () => {
    const v = await call('POST', '/api/orders', { items, contact: {}, address: {} })
    expect(v.status).toBe(422)
    expect(v.error.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['email', 'fullName', 'line1', 'city', 'state', 'zip']))
    const before = (await call('GET', '/api/products/speckled-stoneware-mug')).data.product
    const o = await call('POST', '/api/orders', { items, contact: { email: 'guest@example.com', fullName: 'Guest Buyer' }, address: { line1: '120 King St', city: 'Alexandria', state: 'VA', zip: '22314' } })
    expect(o.status).toBe(201)
    expect(o.data.payment.mode).toBe('none')
    expect(o.data.order.vendorOrders.length).toBe(2)
    expect(o.data.order.payment.status).toBe('paid')
    const vo = o.data.order.vendorOrders[0]
    expect(vo.payoutCents).toBe(vo.subtotalCents + vo.shippingCents - vo.platformFeeCents)
    state.order = o.data.order; state.key = o.data.accessKey
    const after = (await call('GET', '/api/products/speckled-stoneware-mug')).data.product
    expect(after.stock).toBe(before.stock - 2)
    expect((await call('GET', `/api/orders/${o.data.order.id}`)).status).toBe(403)
    expect((await call('GET', `/api/orders/${o.data.order.id}?key=${state.key}`)).data.id).toBe(o.data.order.id)
    // Jane's order (signed in)
    const j = await call('POST', '/api/orders', { items: [{ productId: 'prd_020', quantity: 1 }], contact: { fullName: 'Jane Parker' }, address: { line1: '1 Main', city: 'Richmond', state: 'VA', zip: '23220' } }, state.jane)
    expect(j.status).toBe(201)
    expect((await call('GET', '/api/orders', undefined, state.jane)).data.length).toBe(1)
  })

  test('sold-out protection', async () => {
    const r = await call('POST', '/api/checkout/quote', { items: [{ productId: 'prd_003', quantity: 99 }] })
    expect(r.data.errors[0].message).toMatch(/Only \d+ left/)
  })
})

describe('seller', () => {
  test('dashboard, ship with tracking, deliver, reviews', async () => {
    const t = await loginFixture('usr_seller_blueridge')
    state.seller = t
    const dash = await call('GET', '/api/seller/dashboard', undefined, t)
    expect(dash.data.stats.openOrders).toBe(1)
    const orders = await call('GET', '/api/seller/orders', undefined, t)
    const vo = orders.data[0]
    expect(vo.shipTo.line1).toBe('120 King St')
    expect((await call('PATCH', `/api/seller/orders/${vo.id}`, { status: 'shipped' }, t)).error.details[0].field).toBe('tracking')
    expect((await call('PATCH', `/api/seller/orders/${vo.id}`, { status: 'delivered' }, t)).status).toBe(409)
    expect((await call('PATCH', `/api/seller/orders/${vo.id}`, { status: 'shipped', carrier: 'USPS', tracking: '9400111899223' }, t)).data.status).toBe('shipped')
    // buyer can't review before delivery
    expect((await call('POST', '/api/reviews', { vendorOrderId: vo.id, productId: 'prd_002', rating: 5, key: state.key })).status).toBe(409)
    expect((await call('PATCH', `/api/seller/orders/${vo.id}`, { status: 'delivered' }, t)).data.status).toBe('delivered')
    // WP9 Money view: the delivered order is in this week's earnings and ready to pay out (no transfer queued without Stripe).
    const pay = (await call('GET', '/api/seller/payouts', undefined, t)).data
    expect(pay.money.weeks).toHaveLength(12)
    expect(pay.money.weeks.at(-1).earningsCents).toBeGreaterThanOrEqual(vo.payoutCents)
    expect(pay.money.payouts.readyCents).toBe(pay.availableCents)
    expect(pay.money.payouts.paidCents + pay.money.payouts.sendingCents + pay.money.payouts.needsReviewCents + pay.money.payouts.readyCents + pay.money.payouts.inProgressCents)
      .toBe(pay.availableCents + pay.pendingCents)
    const otherPay = (await call('GET', '/api/seller/payouts', undefined, await loginFixture('usr_seller_lonestar'))).data
    expect(otherPay.money.weeks.some((w: any) => w.earningsCents === vo.payoutCents && w.orders > 0) && otherPay.orders.some((o: any) => o.id === vo.id)).toBe(false)
    const rev = await call('POST', '/api/reviews', { vendorOrderId: vo.id, productId: 'prd_002', rating: 5, body: 'Beautiful glaze, even nicer in person.', key: state.key })
    expect(rev.status).toBe(201)
    expect(rev.data.authorName).toBe('Guest B.')
    expect((await call('POST', '/api/reviews', { vendorOrderId: vo.id, productId: 'prd_002', rating: 4, key: state.key })).status).toBe(409)
    const p = await call('GET', '/api/products/speckled-stoneware-mug')
    expect(p.data.product.ratingAvg).toBe(5)
    expect(p.data.reviews.length).toBe(1)
    expect((await call('POST', `/api/seller/reviews/${rev.data.id}/reply`, { body: 'Thank you!' }, t)).data.reply).toBe('Thank you!')
    // other seller cannot touch this order
    const other = await loginFixture('usr_seller_lonestar')
    expect((await call('PATCH', `/api/seller/orders/${vo.id}`, { status: 'shipped' }, other)).status).toBe(404)
    // buyers cannot reach seller endpoints
    expect((await call('GET', '/api/seller/dashboard', undefined, state.jane)).status).toBe(403)
  })

  test('product editor with per-option stock', async () => {
    const t = state.seller
    const bad = await call('POST', '/api/seller/products', { title: '', priceCents: 50, images: [] }, t)
    expect(bad.error.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['title', 'category', 'priceCents', 'images']))
    const onePhoto = await call('POST', '/api/seller/products', { title: 'Glazed Pasta Bowl', category: 'kitchen-dining', priceCents: 3800, stock: 1, images: ['https://cdn.example.com/a.jpg'], status: 'published' }, t)
    expect(onePhoto.status).toBe(422)
    expect(onePhoto.error.details).toEqual([{ field: 'images', message: 'Add at least 3 photos to publish (you have 1). You can save it as a draft for now.' }])
    const created = await call('POST', '/api/seller/products', {
      title: 'Glazed Pasta Bowl', category: 'kitchen-dining', priceCents: 3800, images: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg', 'https://cdn.example.com/c.jpg'], status: 'published',
      variants: { name: 'Glaze', options: [{ label: 'Sea', stock: 2 }, { label: 'Sand', stock: 0, priceCents: 4200 }] },
    }, t)
    expect(created.status).toBe(201)
    expect(created.data.stock).toBeNull()
    const q = await call('POST', '/api/checkout/quote', { items: [{ productId: created.data.id, variant: 'Sand', quantity: 1 }] })
    expect(q.data.errors[0].message).toBe('Sold out.')
    const q2 = await call('POST', '/api/checkout/quote', { items: [{ productId: created.data.id, variant: 'Sea', quantity: 2 }] })
    expect(q2.data.shops[0].items[0].lineCents).toBe(7600)
    state.newProduct = created.data
  })

  test('messages between buyer and seller', async () => {
    const m = await call('POST', '/api/messages', { shopId: 'shp_blueridge', productId: 'prd_002', body: 'Is it dishwasher safe?' }, state.jane)
    expect(m.status).toBe(201)
    const threads = await call('GET', '/api/messages/threads', undefined, state.seller)
    expect(threads.data[0].messages[0].body).toBe('Is it dishwasher safe?')
    const reply = await call('POST', `/api/messages/threads/${threads.data[0].id}`, { body: 'Yes, top rack.' }, state.seller)
    expect(reply.data.messages.length).toBe(2)
    expect((await call('POST', '/api/messages', { shopId: 'shp_blueridge', body: 'hi' })).error.details[0].field).toBe('email')
  })

  test('new seller application → pending → verification', async () => {
    const r = await call('POST', '/api/seller/applications', { shopName: 'Chesapeake Candle Co', category: 'Home & living', city: 'Annapolis', state: 'MD', fullName: 'Sam Rivera', email: 'sam@example.com', password: 'Candles2026' })
    expect(r.data.user.role).toBe('seller')
    state.sam = r.data.accessToken
    expect((await call('GET', '/api/shops/chesapeake-candle-co')).status).toBe(404) // pending shops are not public
    const bad = await call('PUT', '/api/seller/verification', { businessType: 'individual' }, state.sam)
    expect(bad.error.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['legalName', 'phone', 'address', 'agreement']))
    const ok = await call('PUT', '/api/seller/verification', { businessType: 'individual', legalName: 'Samuel Rivera', phone: '(410) 555-0144', addressLine1: '12 Duke St', city: 'Annapolis', state: 'MD', zip: '21401', homeBased: true, agreement: true }, state.sam)
    expect(ok.data.status).toBe('submitted')
    expect(ok.data.addressLine1).toBeUndefined()
    expect((await call('POST', '/api/seller/applications', { shopName: 'X shop', category: 'a', city: 'b', state: 'ZZ' }, state.sam)).status).toBe(422)
  })
})

describe('admin', () => {
  test('permissions per staff role', async () => {
    state.admin = await loginFixture('usr_super_admin')
    state.support = await loginFixture('usr_support')
    state.mod = await loginFixture('usr_moderator')
    expect((await call('GET', '/api/admin/stats', undefined, state.mod)).status).toBe(200)
    expect((await call('GET', '/api/admin/orders', undefined, state.mod)).status).toBe(403)
    expect((await call('GET', '/api/admin/sellers', undefined, state.support)).status).toBe(200)
    expect((await call('PATCH', '/api/admin/sellers/x', { status: 'approved' }, state.support)).status).toBe(403)
    expect((await call('GET', '/api/admin/finance', undefined, state.support)).status).toBe(403)
    expect((await call('GET', '/api/admin/stats', undefined, state.jane)).status).toBe(403)
    expect((await call('GET', '/api/admin/stats')).status).toBe(401)
  })

  test('approve seller, moderate listing, refund, reports', async () => {
    const pending = await call('GET', '/api/admin/sellers?status=pending', undefined, state.mod)
    const shop = pending.data.find((s: any) => s.slug === 'chesapeake-candle-co')
    expect(shop.verificationDetail.legalName).toBe('Samuel Rivera')
    expect((await call('PATCH', `/api/admin/sellers/${shop.id}`, { status: 'suspended' }, state.mod)).error.details[0].field).toBe('reason')
    expect((await call('PATCH', `/api/admin/sellers/${shop.id}`, { status: 'approved' }, state.mod)).data.status).toBe('approved')
    expect((await call('GET', '/api/shops/chesapeake-candle-co')).data.shop.verified).toBe(true)
    // moderation
    expect((await call('PATCH', `/api/admin/products/${state.newProduct.id}`, { status: 'removed' }, state.mod)).status).toBe(422)
    expect((await call('PATCH', `/api/admin/products/${state.newProduct.id}`, { status: 'removed', reason: 'Prohibited item' }, state.mod)).data.status).toBe('removed')
    expect((await call('GET', `/api/products/${state.newProduct.slug}`)).status).toBe(404)
    // report
    await call('POST', '/api/reports', { targetType: 'product', targetId: 'prd_001', reason: 'Counterfeit' })
    const reps = await call('GET', '/api/admin/reports', undefined, state.mod)
    expect(reps.data[0].target).toBeTruthy()
    expect((await call('PATCH', `/api/admin/reports/${reps.data[0].id}`, { status: 'resolved' }, state.mod)).data.status).toBe('resolved')
    // refund by support
    const vo2 = state.order.vendorOrders[1]
    const max = vo2.subtotalCents + vo2.shippingCents + vo2.taxCents
    expect((await call('POST', `/api/admin/orders/${state.order.id}/refunds`, { vendorOrderId: vo2.id, amountCents: max + 1, reason: 'x' }, state.support)).status).toBe(422)
    const part = await call('POST', `/api/admin/orders/${state.order.id}/refunds`, { vendorOrderId: vo2.id, amountCents: 1000, reason: 'Damaged in transit' }, state.support)
    expect(part.data.refunds.length).toBe(1)
    const rest = await call('POST', `/api/admin/orders/${state.order.id}/refunds`, { vendorOrderId: vo2.id, amountCents: max - 1000, reason: 'Goodwill' }, state.support)
    expect(rest.data.vendorOrders[1].status).toBe('refunded')
  })

  test('users, staff, categories, settings, finance, audit', async () => {
    const users = await call('GET', '/api/admin/users?q=jane', undefined, state.support)
    const jane = users.data[0]
    expect(jane.orderCount).toBe(1)
    expect((await call('PATCH', `/api/admin/users/${jane.id}`, { status: 'disabled' }, state.support)).data.status).toBe('disabled')
    expect((await call('POST', '/api/auth/login', { email: 'jane@example.com', password: 'Handmade2026' })).status).toBe(403)
    expect((await call('PATCH', `/api/admin/users/${jane.id}`, { staffRole: 'support' }, state.support)).status).toBe(403) // support can't grant staff
    await call('PATCH', `/api/admin/users/${jane.id}`, { status: 'active' }, state.support)
    const staff = await call('POST', '/api/admin/staff', { email: 'ops@voxbazaar.dev', fullName: 'Ops Lead', staffRole: 'support', password: 'Opsteam2026' }, state.admin)
    expect(staff.data.staffRole).toBe('support')
    expect((await call('POST', '/api/admin/staff', { email: seedAccounts.find(u => u.id === 'usr_seller_blueridge')!.email, staffRole: 'support' }, state.admin)).status).toBe(422)
    const me = (await call('GET', '/api/auth/me', undefined, state.admin)).data
    expect((await call('PATCH', `/api/admin/users/${me.id}`, { status: 'disabled' }, state.admin)).status).toBe(409)
    // categories
    expect((await call('POST', '/api/admin/categories', { name: 'Baked Goods & Food' }, state.admin)).status).toBe(422)
    const c = await call('POST', '/api/admin/categories', { name: 'Personalized Gifts' }, state.admin)
    expect(c.data.slug).toBe('personalized-gifts')
    await call('PATCH', '/api/admin/categories/personalized-gifts', { active: false }, state.admin)
    expect((await call('GET', '/api/categories')).data.find((x: any) => x.slug === 'personalized-gifts')).toBeUndefined()
    // settings
    expect((await call('PUT', '/api/admin/settings', { platformFeeRate: 0.5 }, state.admin)).status).toBe(422)
    const s = await call('PUT', '/api/admin/settings', { platformFeeRate: 0.04, homeBanner: { enabled: true, title: 'Holiday Market', body: 'Gifts from local makers', linkText: 'Shop gifts', linkUrl: '/products?tags=personalized' }, featuredShopIds: ['shp_loom'] }, state.admin)
    expect(s.data.platformFeeRate).toBe(0.04)
    const home = await call('GET', '/api/home')
    expect(home.data.banner.title).toBe('Holiday Market')
    expect(home.data.featuredShops.map((x: any) => x.id)).toEqual(['shp_loom'])
    expect((await call('PUT', '/api/admin/settings', { platformFeeRate: 0.04 }, state.mod)).status).toBe(403)
    // New-seller payout hold: off by default, validated, and computed from the shop's first paid sale in the database.
    expect((await call('GET', '/api/admin/settings', undefined, state.admin)).data.payoutHold).toEqual({ enabled: false, days: 14 })
    const badHold = await call('PUT', '/api/admin/settings', { payoutHold: { enabled: true, days: 90 } }, state.admin)
    expect([badHold.status, badHold.error.details[0].field]).toEqual([422, 'payoutHold.days'])
    const { sql: db } = await import('../src/lib/db'), { SqlPaymentTransaction } = await import('../src/lib/payment-store')
    const holdOf = (shopId: string) => db.begin((tx: any) => new SqlPaymentTransaction(tx).payoutHoldUntil(shopId))
    expect(await holdOf('shp_blueridge')).toBeNull()
    expect((await call('PUT', '/api/admin/settings', { payoutHold: { enabled: true, days: 10 } }, state.admin)).data.payoutHold).toEqual({ enabled: true, days: 10 })
    const [{ first }] = await db`select min(vo.created_at) as first from vendor_orders vo join orders o on o.id = vo.order_id where vo.shop_id = 'shp_blueridge' and o.payment->>'status' = 'paid'`
    expect(await holdOf('shp_blueridge')).toBe(first ? new Date(new Date(first).getTime() + 10 * 86_400_000).toISOString() : null)
    expect((await call('PUT', '/api/admin/settings', { payoutHold: { enabled: false, days: 10 } }, state.admin)).status).toBe(200)
    expect(await holdOf('shp_blueridge')).toBeNull()
    // finance
    const f = await call('GET', '/api/admin/finance', undefined, state.admin)
    expect(f.data.orders).toBe(2)
    expect(f.data.refundsCents).toBeGreaterThan(0)
    expect(f.data.byShop.length).toBeGreaterThan(0)
    const audit = await call('GET', '/api/admin/audit', undefined, state.admin)
    expect(audit.data.some((a: any) => a.action.startsWith('Refund'))).toBe(true)
  })

  test('media upload requires seller or staff; files are served', async () => {
    // Independent of earlier order/user tests so this regression can run first by name.
    const buyer = await loginFixture('usr_buyer_a'), seller = await loginFixture('usr_seller_blueridge')
    const staff = await loginFixture('usr_super_admin')
    const { UPLOAD_DIR } = await import('../src/lib/services')
    const { resolveUploadFile } = await import('../src/lib/media-path')
    const { unlink } = await import('node:fs/promises')
    const uploaded: string[] = []
    try {
      const fd = new FormData()
      fd.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], '../untrusted-client-name.jpg', { type: 'image/jpeg' }))
      expect((await call('POST', '/api/media', fd)).status).toBe(401)
      expect((await call('POST', '/api/media', fd, buyer)).status).toBe(403)
      for (const token of [seller, staff]) {
        const up = await call('POST', '/api/media', fd, token)
        expect(up.status).toBe(201)
        expect(up.data.url).toContain('/uploads/')
        const name = up.data.url.split('/uploads/')[1]
        uploaded.push(name)
        expect(name).not.toContain('untrusted-client-name')
        const res = await handle(new Request('http://test/uploads/' + name))
        expect(res.status).toBe(200)
        expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0xe0])
      }
      for (const name of ['..%5csecret', '..%2fsecret', 'CON.jpg', 'bad%25name.jpg'])
        expect((await handle(new Request('http://test/uploads/' + name))).status).toBe(404)
      const bad = new FormData()
      bad.append('file', new File(['x'], 'a.exe', { type: 'application/octet-stream' }))
      expect((await call('POST', '/api/media', bad, seller)).status).toBe(422)
    } finally {
      // Remove only this case's server-generated files; never recursively delete storage.
      for (const name of uploaded) await unlink(resolveUploadFile(UPLOAD_DIR, name))
    }
  })
})

})
