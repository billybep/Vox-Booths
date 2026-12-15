// Contract checks against the COMMITTED backend (snapshot of fix/backend-security-p0 @ 95cfbf4 in this folder).
// No browser, no real backend: these check the web client and the test fixture against the backend's routes, error
// codes and DTO fields. They do not prove the running API behaves this way; tests/integration does that.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backendDtos, backendRoutes, missingFields } from '../support/contract.mjs'
const checkoutSafety = JSON.parse(readFileSync(new URL('./checkout-safety.additive.json', import.meta.url), 'utf8'))
import { FIXTURE_PASSWORD, startFixtureApi } from '../support/fixture-api/server.mjs'

const authSessions = JSON.parse(readFileSync(new URL('./auth-sessions.additive.json', import.meta.url), 'utf8'))
const SRC = fileURLToPath(new URL('../../src/', import.meta.url))
const source = (p) => readFileSync(join(SRC, p), 'utf8')
const staffMfa = JSON.parse(readFileSync(new URL('./staff-mfa.additive.json', import.meta.url), 'utf8'))
const siteImages = JSON.parse(readFileSync(new URL('./site-images.additive.json', import.meta.url), 'utf8'))
const bazaarDays = JSON.parse(readFileSync(new URL('./bazaar-days.additive.json', import.meta.url), 'utf8'))
const storeHours = JSON.parse(readFileSync(new URL('./store-hours.additive.json', import.meta.url), 'utf8'))
const follows = JSON.parse(readFileSync(new URL('./follows.additive.json', import.meta.url), 'utf8'))
const live = JSON.parse(readFileSync(new URL('./live.additive.json', import.meta.url), 'utf8'))
const shipping = JSON.parse(readFileSync(new URL('./shipping.additive.json', import.meta.url), 'utf8'))
const sellerSubscription = JSON.parse(readFileSync(new URL('./seller-subscription.additive.json', import.meta.url), 'utf8'))
const sellerMoney = JSON.parse(readFileSync(new URL('./seller-money.additive.json', import.meta.url), 'utf8'))
const sellerOnboarding = JSON.parse(readFileSync(new URL('./seller-onboarding.additive.json', import.meta.url), 'utf8'))
const reviewPhotos = JSON.parse(readFileSync(new URL('./review-photos.additive.json', import.meta.url), 'utf8'))
const boothBazaarDays = JSON.parse(readFileSync(new URL('./booth-bazaar-days.additive.json', import.meta.url), 'utf8'))
const routeMatchers = [...backendRoutes.routes, ...checkoutSafety.routes, ...staffMfa.routes, ...siteImages.routes, ...bazaarDays.routes, ...storeHours.routes, ...follows.routes, ...live.routes, ...shipping.routes, ...sellerSubscription.routes, ...reviewPhotos.routes].map((r) => { const [method, path] = r.split(' '); return { route: r, method, re: new RegExp('^' + path.replace(/:[^/]+/g, '[^/]+') + '$') } })
const matchRoute = (method, path) => routeMatchers.find((r) => r.method === method && r.re.test(path))

/** Every API call the web client makes: http.<verb>('path' + id) or `template/${id}`, plus the client's own refresh. */
function clientCalls() {
  const text = source('api/http.js'), calls = []
  for (const m of text.matchAll(/http\.(get|post|put|patch|del|list)\(\s*(?:'([^']*)'|`([^`]*)`)(\s*\+)?/g)) {
    const method = { del: 'DELETE', list: 'GET' }[m[1]] || m[1].toUpperCase()
    const path = (m[2] ?? m[3]).replace(/\$\{[^}]+\}/g, 'x') + (m[4] ? 'x' : '')
    calls.push(`${method} ${path}`)
  }
  for (const m of text.matchAll(/authenticate\(\s*'(\/api\/auth\/(?:login|register))'/g)) calls.push('POST ' + m[1])
  for (const action of ['refresh', 'logout']) if (source('api/client.js').includes("'/api/auth/" + action + "'")) calls.push('POST /api/auth/' + action)
  return [...new Set(calls)]
}

describe('web client ↔ backend routes (contract)', () => {
  test('every call the web client makes maps to a committed backend route', () => {
    const calls = clientCalls()
    assert.ok(calls.length >= 60, `expected the full client surface, found ${calls.length}`)
    const unmatched = calls.filter((c) => { const [m, p] = c.split(' '); return !matchRoute(m, p) })
    assert.deepEqual(unmatched, [])
  })
  test('backend routes the web never calls are the known server-only ones', () => {
    const used = new Set(clientCalls().map((c) => { const [m, p] = c.split(' '); return matchRoute(m, p)?.route }))
    const unused = backendRoutes.routes.filter((r) => !used.has(r))
    // The reset-request route remains a uniform 503 until approved mail delivery exists; no web control should call it.
    assert.deepEqual(unused.sort(), ['GET /api/health', 'GET /uploads/:name', 'POST /api/auth/password-reset', 'POST /api/webhooks/stripe'], 'a new backend route may need UI support')
  })
})

describe('error codes handled by the web (contract)', () => {
  const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.(t|j)sx?$/.test(f) ? [join(dir, f)] : []))
  const handled = new Set()
  for (const file of files(SRC)) {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/(?:code\s*===\s*|code:\s*)'([A-Z][A-Z0-9_]{3,})'/g)) handled.add(m[1])
    for (const m of text.matchAll(/^\s*([A-Z][A-Z0-9_]{3,}):\s*['`]/gm)) handled.add(m[1])       // keys of error-message maps
    for (const m of text.matchAll(/\[\s*('[A-Z][A-Z0-9_]+'(?:\s*,\s*'[A-Z][A-Z0-9_]+')*)\s*\]/g)) for (const c of m[1].matchAll(/'([A-Z][A-Z0-9_]+)'/g)) handled.add(c[1])
  }
  for (const c of ['PAYMENTS_NOT_CONFIGURED', 'PAYMENT_SAFETY_DISABLED']) if (source('lib/apiErrors.ts').includes(`${c}:`)) handled.add(c)

  test('every error code the web reacts to is one the backend can return', () => {
    const unknown = [...handled].filter((c) => !backendRoutes.errorCodes[c] && !checkoutSafety.errorCodes[c] && !authSessions.errorCodes[c] && !bazaarDays.errorCodes[c] && !follows.errorCodes[c] && !live.errorCodes[c] && !shipping.errorCodes[c] && !reviewPhotos.errorCodes[c] && !authSessions.clientOnlyCodes.includes(c) && !backendDtos.clientOnlyCodes.includes(c) && !checkoutSafety.clientOnlyCodes.includes(c))
    assert.deepEqual(unknown, [])
    assert.ok(handled.has('PRODUCT_CHANGED') && handled.has('REFUND_REQUIRES_RECONCILIATION'), 'scan found the known handlers')
  })
  test('status-specific handling matches the backend (502 transfer outcome)', () => {
    assert.match(source('seller/Orders.tsx'), /TRANSFER_REQUIRES_RECONCILIATION' && error\.status === 502/)
    assert.ok(backendRoutes.errorCodes.TRANSFER_REQUIRES_RECONCILIATION.includes(502))
  })
})

describe('test fixture ↔ backend response shapes (contract)', () => {
  const api = startFixtureApi({ port: 4310 })
  before(() => api.ready)
  after(() => api.close())
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`${api.url}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) })
    return { status: res.status, cookie: res.headers.get('set-cookie'), json: await res.json() }
  }
  const expectShape = (kind, obj) => assert.deepEqual(missingFields(kind, obj), [], `${kind} is missing backend fields`)

  test('auth: login, refresh and me', async () => {
    api.reset('busy')
    const login = await call('POST', '/api/auth/login', { email: 'buyer.a@example.com', password: FIXTURE_PASSWORD })
    expectShape('session', login.json.data); expectShape('user', login.json.data.user)
    const refreshed = await call('POST', '/api/auth/refresh', {}, { Cookie: login.cookie.split(';')[0] })
    expectShape('refresh', refreshed.json.data)
    expectShape('user', (await call('GET', '/api/auth/me', undefined, { Authorization: `Bearer ${refreshed.json.data.accessToken}` })).json.data)
  })
  test('catalog: listings, product page, shop page, home, quote', async () => {
    api.reset('busy')
    const list = (await call('GET', '/api/products')).json
    expectShape('listing', list.data[0]); expectShape('shopSummary', list.data[0].shop); assert.ok(list.meta.total > 0)
    const page = (await call('GET', `/api/products/${list.data[0].slug}`)).json.data
    expectShape('productPage', page); expectShape('publicShop', page.shop)
    expectShape('shopPage', (await call('GET', `/api/shops/${page.shop.slug}`)).json.data)
    expectShape('home', (await call('GET', '/api/home')).json.data)
    expectShape('quote', (await call('POST', '/api/checkout/quote', { items: [{ productId: list.data[0].id, quantity: 1 }] })).json.data)
  })
  test('seller: products, shop, orders, payouts, dashboard', async () => {
    api.reset('busy'); api.setRole('seller')
    const products = (await call('GET', '/api/seller/products')).json.data
    expectShape('product', products[0]); expectShape('product', (await call('GET', `/api/seller/products/${products[0].id}`)).json.data)
    expectShape('sellerShop', (await call('GET', '/api/seller/shop')).json.data)
    for (const o of (await call('GET', '/api/seller/orders')).json.data) expectShape('sellerOrder', o)
    expectShape('payouts', (await call('GET', '/api/seller/payouts')).json.data)
    expectShape('dashboard', (await call('GET', '/api/seller/dashboard')).json.data)
  })
  test('booth page: the Bazaar Days where the maker has a booth (additive field)', async () => {
    api.reset('busy'); api.setRole(null)
    const has = (kind, obj) => assert.deepEqual(boothBazaarDays.responseFields[kind].filter((f) => !(obj && Object.hasOwn(obj, f))), [], `${kind} is missing fields`)
    const page = (await call('GET', '/api/shops/green-mountain-woodshop')).json.data
    has('shopPage', page); assert.ok(page.bazaarDays.length > 0)
    for (const d of page.bazaarDays) has('bazaarDaySummary', d)
    assert.deepEqual((await call('GET', '/api/shops/blue-ridge-clayworks')).json.data.bazaarDays, [])
  })
  test('seller payouts: money view (additive, integer cents)', async () => {
    const has = (kind, obj) => assert.deepEqual(sellerMoney.responseFields[kind].filter((f) => !(obj && Object.hasOwn(obj, f))), [], `${kind} is missing fields`)
    for (const scenario of ['busy', 'pending']) {
      api.reset(scenario); api.setRole('seller')
      const p = (await call('GET', '/api/seller/payouts')).json.data
      has('payouts', p); has('money', p.money); has('moneyTotals', p.money.totals); has('moneyPayouts', p.money.payouts)
      assert.equal(p.money.weeks.length, sellerMoney.weeks)
      for (const w of p.money.weeks) { has('moneyWeek', w); assert.match(w.weekStart, /^\d{4}-\d{2}-\d{2}$/); assert.equal(new Date(w.weekStart + 'T00:00:00Z').getUTCDay(), 1, 'weeks start on Monday') }
      const amounts = [...p.money.weeks.flatMap((w) => [w.salesCents, w.feeCents, w.earningsCents]), ...Object.entries(p.money.payouts).filter(([k]) => k.endsWith('Cents')).map(([, v]) => v)]
      assert.ok(amounts.every(Number.isSafeInteger), 'money is integer cents')
    }
  })
  test('seller dashboard: launch checklist, today and audience (additive fields)', async () => {
    const has = (kind, obj) => assert.deepEqual(sellerOnboarding.responseFields[kind].filter((f) => !(obj && Object.hasOwn(obj, f))), [], `${kind} is missing fields`)
    for (const scenario of ['busy', 'pending']) {
      api.reset(scenario); api.setRole('seller')
      const d = (await call('GET', '/api/seller/dashboard')).json.data
      has('dashboard', d); has('onboarding', d.onboarding); has('today', d.today); has('audience', d.audience)
      for (const s of d.onboarding.steps) { has('onboardingStep', s); assert.ok(sellerOnboarding.stepKeys.includes(s.key), s.key) }
      const booth = d.onboarding.steps.find((s) => s.key === 'booth'); has('boothStep', booth)
      assert.ok(booth.missing.every((k) => sellerOnboarding.boothFields.includes(k)), 'booth.missing uses known fields')
      assert.equal(booth.done, booth.missing.length === 0)
      assert.equal(d.onboarding.total, d.onboarding.steps.length)
      if (d.today.nextBazaarDay) has('nextBazaarDay', d.today.nextBazaarDay)
    }
  })
  test('admin sellers: boothProfileMissing (additive, informational)', async () => {
    api.reset('busy'); api.setRole('admin')
    const list = (await call('GET', '/api/admin/sellers')).json.data
    for (const s of list) { assert.deepEqual(sellerOnboarding.responseFields.adminSeller.filter((f) => !Object.hasOwn(s, f)), []); assert.ok(s.boothProfileMissing.every((k) => sellerOnboarding.boothFields.includes(k))) }
    assert.ok(list.some((s) => s.boothProfileMissing.length > 0), 'the fixture has an incomplete booth')
  })
  test('buyer orders', async () => {
    api.reset('busy'); api.setRole('buyer')
    const [order] = (await call('GET', '/api/orders')).json.data
    expectShape('order', order); expectShape('vendorOrder', order.vendorOrders[0])
  })
  test('reviews: photos and verifiedPurchase (additive), photo upload for a delivered order', async () => {
    const has = (kind, obj) => assert.deepEqual(reviewPhotos.responseFields[kind].filter((f) => !(obj && Object.hasOwn(obj, f))), [], `${kind} is missing fields`)
    api.reset('seed'); api.setRole(null)
    const reviews = (await call('GET', '/api/products/tenmoku-glazed-tea-bowl')).json.data.reviews
    assert.ok(reviews.length > 0, 'the fixture has a review')
    for (const r of reviews) { has('review', r); assert.ok(r.photos.length <= reviewPhotos.maxPhotos) }
    const form = new FormData(); form.set('file', new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), 'p.jpg'); form.set('vendorOrderId', 'VB-FXR001-1'); form.set('key', 'fixture-review-key')
    const up = await fetch(api.url + '/api/reviews/photos', { method: 'POST', body: form })
    assert.ok(up.ok, String(up.status)); has('reviewPhotoUpload', (await up.json()).data)
  })
  test('admin: stats, sellers, listings, orders, refunds, reports, reviews, audit, settings, users', async () => {
    api.reset('busy'); api.setRole('admin')
    expectShape('adminStats', (await call('GET', '/api/admin/stats')).json.data)
    expectShape('adminSeller', (await call('GET', '/api/admin/sellers')).json.data[0])
    expectShape('adminProduct', (await call('GET', '/api/admin/products')).json.data[0])
    const orders = (await call('GET', '/api/admin/orders')).json.data
    for (const o of orders) { expectShape('order', o); for (const v of o.vendorOrders) expectShape('vendorOrder', v); for (const r of o.refunds) expectShape('refund', r) }
    assert.ok(orders.some((o) => o.refunds.length), 'fixture includes refunds')
    expectShape('report', (await call('GET', '/api/admin/reports')).json.data[0])
    expectShape('adminReview', (await call('GET', '/api/admin/reviews')).json.data[0])
    expectShape('auditEntry', (await call('GET', '/api/admin/audit')).json.data[0])
    expectShape('settings', (await call('GET', '/api/admin/settings')).json.data)
    expectShape('adminUser', (await call('GET', '/api/admin/users')).json.data[0])
  })
  test('the fixture answers with the backend error envelope and codes', async () => {
    api.reset('busy'); api.setRole('seller')
    const res = await call('PUT', '/api/seller/products/prd_001', { title: 'x', category: 'ceramics', priceCents: 2500, images: ['https://x'] })
    assert.equal(res.status, 422); assert.equal(res.json.error.code, 'VALIDATION_ERROR'); assert.equal(res.json.error.details.at(-1).field, 'updatedAt')
    assert.ok(backendRoutes.errorCodes[res.json.error.code])
  })
})
