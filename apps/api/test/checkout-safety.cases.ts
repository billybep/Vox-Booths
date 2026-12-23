import { stripeTestCredentialDigest } from '../src/lib/stripe-test-config'
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { MemoryPaymentStore } from './helpers/payment-memory-store'

// Synthetic fixtures only. The database, Stripe and email are mocked before any API module is imported.
const config: any = {
  nodeEnv: 'test', paymentSafetyEnabled: true, stripeSecretKey: 'sk_test_unit_fixture', stripeWebhookSecret: 'whsec_unit_fixture',
  allowUnpaidTestOrders: false, jwtSecret: 'checkout-safety-unit-only', accessTtlSec: 900, corsOrigins: ['http://test'], webUrl: 'http://test',
  s3: { bucket: '' }, resendApiKey: '', checkoutReservationMinutes: 60, checkoutRateLimitPerIp: 0, checkoutRateLimitPerIdentity: 0,
}
Object.assign(config,{stripeTestPublishableKey:'pk_test_fixture',stripeTestAccountId:'acct_fixture'})
Object.defineProperty(config,'stripeTestCredentialDigest',{get:()=>stripeTestCredentialDigest({stripeSecretKey:config.stripeSecretKey,stripeWebhookSecret:config.stripeWebhookSecret,stripeTestPublishableKey:'pk_test_fixture',stripeTestAccountId:'acct_fixture'})})
mock.module('../src/lib/env', () => ({ env: config }))

// ---------------- Route-level database model (text-matched SQL, serialized transactions with rollback) ----------------
const empty = () => ({ orders: new Map<string, any>(), vendors: new Map<string, any>(), stock: new Map<string, number>([['product-a', 5], ['product-b', 10]]), audits: [] as string[] })
let db = empty()
const locks: string[] = []
const sql: any = (strings: TemplateStringsArray, ...values: any[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (text === "p.status = 'published' and s.status = 'approved'") return { fragment: text } // built by catalog at import
  let result: any[] = []
  if (text === 'select pg_advisory_xact_lock(?::bigint)') { expect(values[0]).toMatch(/^\d+$/); locks.push(values[0]) }
  else if (text === "select id, payment from orders where payment->>'checkoutKeyHash' = ? limit 1") {
    result = [...db.orders.values()].filter(o => o.payment?.checkoutKeyHash === values[0]).slice(0, 1).map(o => ({ id: o.id, payment: o.payment }))
  } else if (text.startsWith('insert into orders')) {
    const [id, buyer_id, email, access_key, contact, address, items_cents, shipping_cents, tax_cents, total_cents, payment] = values
    if (db.orders.has(id)) throw new Error('duplicate order id')
    db.orders.set(id, { id, buyer_id, email, access_key, contact, address, items_cents, shipping_cents, tax_cents, total_cents, payment, created_at: new Date().toISOString() })
  } else if (text.startsWith('insert into vendor_orders')) {
    const [id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, history] = values
    db.vendors.set(id, { id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, history })
  } else if (text.startsWith('select id, stock, variants from products')) {
    result = db.stock.has(values[0]) ? [{ id: values[0], stock: db.stock.get(values[0]), variants: null }] : []
  } else if (text.startsWith('update products set stock')) { db.stock.set(values[1], values[0]) }
  else if (text.startsWith('select * from orders where id =')) { const o = db.orders.get(values[0]); result = o ? [o] : [] }
  else if (text.startsWith('update orders set payment = ? where id =')) { db.orders.get(values[1]).payment = values[0] }
  else if (text.startsWith('select vo.*, json_build_object')) {
    result = [...db.vendors.values()].filter(v => v.order_id === values[0]).sort((a, b) => a.id.localeCompare(b.id)).map(v => ({ ...v, shop_json: { id: v.shop_id, name: 'Fixture shop' } }))
  } else if (text.startsWith('select * from vendor_orders where order_id =')) {
    result = [...db.vendors.values()].filter(v => v.order_id === values[0]).sort((a, b) => a.id.localeCompare(b.id))
  } else if (text.startsWith("update vendor_orders set status = 'cancelled', history = ? where id =")) {
    Object.assign(db.vendors.get(values[1]), { status: 'cancelled', history: values[0] })
  } else if (text.startsWith('select * from refunds') || text.startsWith('select vendor_order_id, product_id from reviews') || text.startsWith('select u.email from shops')) result = []
  else if (text.startsWith("select to_regclass('shipments')")) result = [{ labels: false }]
  else throw new Error('Unexpected fixture SQL: ' + text)
  return Promise.resolve(structuredClone(result))
}
let tail = Promise.resolve()
const transactionContext = new AsyncLocalStorage<boolean>()
const inRouteTransaction = () => transactionContext.getStore() === true
sql.begin = async (fn: (tx: any) => Promise<unknown>) => {
  const previous = tail; let release!: () => void
  tail = new Promise<void>(r => { release = r }); await previous
  const snapshot = structuredClone({ orders: db.orders, vendors: db.vendors, stock: db.stock, audits: db.audits })
  try { return await transactionContext.run(true, () => fn(sql)) } catch (e) { db = snapshot; throw e } finally { release() }
}
sql.unsafe = () => { throw new Error('Raw SQL execution forbidden') }
const audit = mock(async (actor: string, action: string) => { db.audits.push(actor + ':' + action) })
const quoteFor = (lines: any[]) => {
  const shops = ['shop-a', 'shop-b'].map(shopId => {
    const items = lines.filter(l => (l.productId === 'product-a' ? 'shop-a' : 'shop-b') === shopId)
      .map(l => ({ productId: l.productId, title: l.productId, quantity: l.quantity, unitCents: 1000, lineCents: 1000 * l.quantity }))
    const subtotalCents = items.reduce((a, i) => a + i.lineCents, 0)
    return { shopId, delivery: 'ship', processingDays: [1, 2], items, subtotalCents, shippingCents: 100, taxCents: 0, totalCents: subtotalCents + 100 }
  }).filter(s => s.items.length)
  const sum = (k: string) => shops.reduce((a: number, s: any) => a + s[k], 0)
  return { shops, errors: [], itemsCents: sum('subtotalCents'), shippingCents: sum('shippingCents'), taxCents: 0, totalCents: sum('totalCents') }
}
mock.module('../src/lib/db', () => ({ sql, uid: (p: string) => `${p}_${crypto.randomUUID().slice(0, 8)}`, audit, getSettings: async () => ({ platformFeeRate: 0.05 }), DEFAULT_SETTINGS: {}, j: (v: unknown) => v, textArray: (v: unknown) => v }))
let quoteUnavailable = false
mock.module('../src/lib/quote', () => ({ buildQuote: async (input: any) => {
  if (quoteUnavailable) throw new Error('A sold-out reservation cannot be re-quoted for recovery')
  return quoteFor(input.items || [])
} }))

// ---------------- Stripe model ----------------
const { ApiError } = await import('../src/lib/http')
const providerError = (uncertain: boolean, safeCode: string) => Object.assign(new ApiError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider request could not be confirmed.'), { uncertain, safeCode })
const intents = new Map<string, any>()         // intentId -> PaymentIntent
const byKey = new Map<string, string>()        // idempotency key -> intentId
const calls: { path: string; params: any; method: string; key?: string }[] = []
let onCreate: ((params: any, key?: string) => any) | null = null
let onCancel: ((id: string) => any) | null = null
async function stripe(path: string, params: any = {}, method = 'POST', options: any = {}) {
  expect(inRouteTransaction()).toBe(false) // no provider request may run inside a database transaction
  expect(store.inTransaction()).toBe(false)
  calls.push({ path, params: structuredClone(params), method, key: options.idempotencyKey })
  if (path === '/payment_intents' && method === 'POST') {
    if (onCreate) { const r = onCreate(params, options.idempotencyKey); if (r) return r }
    const existing = options.idempotencyKey && byKey.get(options.idempotencyKey)
    if (existing) return structuredClone(intents.get(existing))
    const pi = { id: 'pi_fixture_' + (intents.size + 1), object: 'payment_intent', amount: params.amount, currency: params.currency, livemode: false,
      status: 'requires_payment_method', client_secret: 'secret_fixture_' + (intents.size + 1), metadata: structuredClone(params.metadata), payment_method_types: params.allowed_payment_method_types || ['card'] }
    intents.set(pi.id, pi); if (options.idempotencyKey) byKey.set(options.idempotencyKey, pi.id)
    return structuredClone(pi)
  }
  const get = path.match(/^\/payment_intents\/(pi_[A-Za-z0-9_]+)$/)
  if (get && method === 'GET') return structuredClone(intents.get(get[1]))
  const cancel = path.match(/^\/payment_intents\/(pi_[A-Za-z0-9_]+)\/cancel$/)
  if (cancel && method === 'POST') {
    if (onCancel) { const r = onCancel(cancel[1]); if (r) return r }
    const pi = intents.get(cancel[1])
    if (!['requires_payment_method', 'requires_confirmation', 'requires_action', 'canceled'].includes(pi.status)) throw providerError(false, 'PAYMENT_INTENT_UNEXPECTED_STATE')
    pi.status = 'canceled'; return structuredClone(pi)
  }
  throw new Error('Unexpected mocked Stripe call: ' + method + ' ' + path)
}
const sendMail = mock(async () => {})
mock.module('../src/lib/services', () => ({
  stripe, stripeEnabled: () => true, sendMail, mailLayout: (_t: string, b: string) => b,
  verifyStripeSignature: async () => true, verifyStripeWebhook: async () => 'platform', storeFile: async () => { throw new Error('forbidden') }, UPLOAD_DIR: '',
}))
globalThis.fetch = (async () => { throw new Error('Network access is forbidden in checkout-safety tests') }) as unknown as typeof fetch

const { handle } = await import('../src/index')
const { createReservationService, paymentIntentParams, paymentIntentKey, PAYMENT_RECOVERY_WINDOW_MS } = await import('../src/lib/checkout-safety')
const { createStripeWebhookProcessor } = await import('../src/lib/stripe-webhooks')

const bag = { items: [{ productId: 'product-a', quantity: 1 }, { productId: 'product-b', quantity: 2 }],
  contact: { email: 'buyer@example.test', fullName: 'Fixture Buyer' }, address: { line1: '1 Test Street', city: 'Test City', state: 'VA', zip: '22314' } }
const KEY = 'checkout-key-' + '0123456789abcdef0123456789abcdef'
async function checkout(body: any = bag, headers: Record<string, string> = {}, ip = '203.0.113.10') {
  // The client address is the connection address (#77); x-forwarded-for is ignored, so each fake client gets its own.
  const response = await handle(new Request('http://test/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }), { requestIP: () => ({ address: ip }) })
  return { status: response.status, payload: await response.json() as any }
}
const createCalls = () => calls.filter(c => c.path === '/payment_intents' && c.method === 'POST')
const onlyOrder = () => { expect(db.orders.size).toBe(1); return [...db.orders.values()][0] }

beforeEach(() => {
  quoteUnavailable = false
  db = empty(); locks.length = 0; intents.clear(); byKey.clear(); calls.length = 0; onCreate = null; onCancel = null; tail = Promise.resolve()
  Object.assign(config, { paymentSafetyEnabled: true, checkoutReservationMinutes: 60, checkoutRateLimitPerIp: 0, checkoutRateLimitPerIdentity: 0 })
  audit.mockClear(); sendMail.mockClear()
})

describe('checkout idempotency (optional Idempotency-Key header)', () => {
  test('buyer-supplied legacy profile or payment methods cannot override server card policy', async () => {
    const result = await checkout({ ...bag, paymentRequestProfile: 'legacy-v1', payment: { paymentRequestProfile: 'legacy-v1' }, allowed_payment_method_types: ['us_bank_account'] }, { 'Idempotency-Key': KEY })
    expect(result.status).toBe(201); expect(onlyOrder().payment.paymentRequestProfile).toBe('card-v2')
    expect(createCalls()[0].params.allowed_payment_method_types).toEqual(['card']); expect(createCalls()[0].params.automatic_payment_methods).toBeUndefined()
    expect(JSON.stringify(result.payload)).not.toContain('paymentRequestProfile')
  })
  test('without a key, behavior is unchanged: each request is a new order', async () => {
    for (let i = 0; i < 2; i++) { const r = await checkout(); expect(r.status, JSON.stringify(r.payload)).toBe(201) }
    expect(db.orders.size).toBe(2); expect(locks).toHaveLength(0); expect(db.stock.get('product-a')).toBe(3)
  })
  test('recovery-only requests require the original key and never create an order', async () => {
    const request = async (headers: Record<string,string>, body: any = bag) => {
      const r = await handle(new Request('http://test/api/orders?recover=1', { method: 'POST', headers: {'Content-Type':'application/json',...headers}, body: JSON.stringify(body) }))
      return {status:r.status, payload:await r.json() as any}
    }
    expect((await request({})).payload.error.code).toBe('CHECKOUT_RECOVERY_KEY_REQUIRED')
    expect((await request({'Idempotency-Key':KEY})).payload.error.code).toBe('CHECKOUT_RECOVERY_NOT_FOUND')
    expect(db.orders.size).toBe(0); expect(createCalls()).toHaveLength(0)
    const first = await checkout(bag, {'Idempotency-Key':KEY})
    quoteUnavailable = true
    db.stock.set('product-a',0); db.stock.set('product-b',0)
    const results = await Promise.all(Array.from({length:5},()=>request({'Idempotency-Key':KEY})))
    for(const r of results) {expect(r.status).toBe(201);expect(r.payload.data.order.id).toBe(first.payload.data.order.id)}
    expect(db.orders.size).toBe(1); expect(db.stock.get('product-a')).toBe(0)
    expect(createCalls()).toHaveLength(1)
    expect((await request({'Idempotency-Key':KEY},{...bag,contact:{...bag.contact,fullName:'Changed name'}})).payload.error.code).toBe('IDEMPOTENCY_KEY_REUSED')
    expect((await request({'Idempotency-Key':KEY},{...bag,contact:{...bag.contact,email:'someone-else@example.test'}})).payload.error.code).toBe('CHECKOUT_RECOVERY_NOT_FOUND')
    expect((await request({'Idempotency-Key':'other-key-0123456789abcdef0123456789abcdef'})).payload.error.code).toBe('CHECKOUT_RECOVERY_NOT_FOUND')
  })
  test('a retried request returns the same order, payment and stock hold', async () => {
    const first = await checkout(bag, { 'Idempotency-Key': KEY }), second = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(first.status).toBe(201); expect(second.status).toBe(201)
    expect(second.payload.data.order.id).toBe(first.payload.data.order.id)
    expect(second.payload.data.accessKey).toBe(first.payload.data.accessKey)
    expect(second.payload.data.payment).toEqual(first.payload.data.payment)
    expect(db.orders.size).toBe(1); expect(db.stock.get('product-a')).toBe(4); expect(db.stock.get('product-b')).toBe(8)
    expect(createCalls()).toHaveLength(1)
  })
  test('concurrent double submits create exactly one order and one stock hold', async () => {
    const results = await Promise.all([1, 2, 3].map(() => checkout(bag, { 'Idempotency-Key': KEY })))
    expect(results.map(r => r.status)).toEqual([201, 201, 201])
    expect(new Set(results.map(r => r.payload.data.order.id)).size).toBe(1)
    expect(db.orders.size).toBe(1); expect(db.stock.get('product-a')).toBe(4); expect(db.stock.get('product-b')).toBe(8)
    // A replay that arrives before the first request linked its intent replays the same idempotent request: one intent.
    expect(new Set(createCalls().map(c => c.key))).toEqual(new Set([paymentIntentKey(onlyOrder().id, 'card-v2')])); expect(intents.size).toBe(1)
    expect(new Set(results.map(r => r.payload.data.payment.clientSecret)).size).toBe(1)
    expect(new Set(locks).size).toBe(1) // every request took the same transaction-scoped lock
  })
  test('reusing a key with a different bag is rejected without side effects', async () => {
    await checkout(bag, { 'Idempotency-Key': KEY })
    const r = await checkout({ ...bag, items: [{ productId: 'product-a', quantity: 2 }] }, { 'Idempotency-Key': KEY })
    expect(r.status).toBe(409); expect(r.payload.error.code).toBe('IDEMPOTENCY_KEY_REUSED')
    expect(db.orders.size).toBe(1); expect(db.stock.get('product-a')).toBe(4); expect(createCalls()).toHaveLength(1)
  })
  test('keys are scoped to the buyer: the same key from another guest email is a separate checkout', async () => {
    await checkout(bag, { 'Idempotency-Key': KEY })
    const other = await checkout({ ...bag, contact: { ...bag.contact, email: 'other@example.test' } }, { 'Idempotency-Key': KEY })
    expect(other.status).toBe(201); expect(db.orders.size).toBe(2)
  })
  test.each(['short', 'x'.repeat(129), 'has spaces in it but is long enough 0123456789', 'semicolons;are;not;allowed;0123456789abcdef', ''])
  ('an invalid key %p is rejected before any side effect', async key => {
    const r = await checkout(bag, { 'Idempotency-Key': key })
    expect(r.status).toBe(422); expect(r.payload.error.details[0].field).toBe('Idempotency-Key')
    expect(db.orders.size).toBe(0); expect(calls).toHaveLength(0)
  })
  test('server-only checkout fields never reach the client DTO', async () => {
    const r = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(r.payload.data.order.payment).toEqual({ status: 'requires_payment', provider: 'stripe', intentId: 'pi_fixture_1' })
    for (const secret of ['checkoutKeyHash', 'checkoutFingerprint', 'reservationExpiresAt', KEY]) expect(JSON.stringify(r.payload)).not.toContain(secret)
    expect(onlyOrder().payment).toMatchObject({ checkoutKeyHash: expect.stringMatching(/^[a-f0-9]{64}$/), checkoutFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(JSON.stringify(onlyOrder().payment)).not.toContain(KEY) // only the scoped hash is stored
  })
})

describe('PaymentIntent creation failures never strand stock', () => {
  test('a definitive Stripe rejection releases every shop order at once', async () => {
    onCreate = () => { throw providerError(false, 'PARAMETER_INVALID') }
    const r = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(r.status).toBe(502); expect(r.payload.error.code).toBe('PAYMENT_PROVIDER_ERROR')
    const o = onlyOrder()
    expect(o.payment).toMatchObject({ status: 'failed', releaseReason: 'payment_setup_rejected' }); expect(o.payment.stockReleasedAt).toBeString()
    expect(db.stock.get('product-a')).toBe(5); expect(db.stock.get('product-b')).toBe(10)
    expect([...db.vendors.values()].map(v => v.status)).toEqual(['cancelled', 'cancelled'])
    const replay = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(replay.status).toBe(409); expect(replay.payload.error.code).toBe('CHECKOUT_EXPIRED'); expect(createCalls()).toHaveLength(1)
  })
  test('an uncertain outcome keeps the hold, and a retry replays the same intent request', async () => {
    let attempt = 0
    onCreate = (_params, key) => { attempt++; if (attempt === 1) { stripeCreateWithoutAnswer(_params, key); throw providerError(true, 'PROVIDER_TIMEOUT') } return null }
    const first = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(first.status).toBe(502)
    expect(onlyOrder().payment.status).toBe('requires_payment'); expect(onlyOrder().payment.intentId).toBeUndefined()
    expect(db.stock.get('product-a')).toBe(4)
    const retry = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(retry.status).toBe(201); expect(retry.payload.data.payment.clientSecret).toBe('secret_fixture_1')
    const [a, b] = createCalls()
    expect(b.key).toBe(a.key); expect(b.params).toEqual(a.params); expect(a.key).toBe(paymentIntentKey(onlyOrder().id, 'card-v2'))
    expect(intents.size).toBe(1); expect(onlyOrder().payment.intentId).toBe('pi_fixture_1'); expect(db.stock.get('product-a')).toBe(4)
  })
  test('a webhook that marks the order paid before checkout links the intent is never overwritten', async () => {
    onCreate = (params, key) => {
      const pi = stripeCreateWithoutAnswer(params, key)
      const o = db.orders.get(params.metadata.order_id) // the signed webhook wins the race and marks the order paid
      o.payment = { ...o.payment, intentId: pi.id, status: 'paid', chargeId: 'ch_fixture', paidAt: new Date().toISOString() }
      return pi
    }
    const r = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(r.status).toBe(201); expect(r.payload.data.payment.mode).toBe('stripe')
    expect(onlyOrder().payment).toMatchObject({ status: 'paid', chargeId: 'ch_fixture', intentId: 'pi_fixture_1' })
  })
})
/** Models Stripe creating the intent although its answer never reaches the API. */
function stripeCreateWithoutAnswer(params: any, key?: string) {
  const pi = { id: 'pi_fixture_' + (intents.size + 1), object: 'payment_intent', amount: params.amount, currency: params.currency, livemode: false,
    status: 'requires_payment_method', client_secret: 'secret_fixture_' + (intents.size + 1), metadata: structuredClone(params.metadata), payment_method_types: params.allowed_payment_method_types || ['card'] }
  intents.set(pi.id, pi); if (key) byKey.set(key, pi.id)
  return structuredClone(pi)
}

describe('checkout rate limiting', () => {
  test('the per-buyer limit returns 429 without creating an order', async () => {
    config.checkoutRateLimitPerIdentity = 2
    const statuses = [] as number[]
    for (let i = 0; i < 3; i++) statuses.push((await checkout(bag, {}, '203.0.113.20')).status)
    expect(statuses).toEqual([201, 201, 429]); expect(db.orders.size).toBe(2)
  })
  test('the per-address limit applies across different guest emails', async () => {
    config.checkoutRateLimitPerIp = 2
    const statuses = [] as number[]
    for (const email of ['a@example.test', 'b@example.test', 'c@example.test']) statuses.push((await checkout({ ...bag, contact: { ...bag.contact, email } }, {}, '203.0.113.30')).status)
    expect(statuses).toEqual([201, 201, 429])
    const r = await checkout({ ...bag, contact: { ...bag.contact, email: 'd@example.test' } }, {}, '203.0.113.31')
    expect(r.status).toBe(201)
  })
  test('a 429 uses the standard error envelope', async () => {
    config.checkoutRateLimitPerIdentity = 1
    const own = { ...bag, contact: { ...bag.contact, email: 'envelope@example.test' } }
    expect((await checkout(own, {}, '203.0.113.40')).status).toBe(201); const r = await checkout(own, {}, '203.0.113.40')
    expect(r.status).toBe(429)
    expect(r.payload).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many checkout attempts. Please wait a few minutes and try again.' } })
  })
})

// ---------------- Reservation expiry (durable service, memory store) ----------------
const store = new MemoryPaymentStore()
const T0 = Date.parse('2026-11-09T12:00:00.000Z')
function reservation(over: { payment?: any; vendorStatus?: string } = {}) {
  store.reset(); store.clock = T0
  store.data.orders.set('order-x', { id: 'order-x', email: 'buyer@example.test', total_cents: 3200, created_at: '2026-11-09T10:00:00.000Z',
    payment: { provider: 'stripe', status: 'requires_payment', intentId: 'pi_x', reservationExpiresAt: '2026-11-09T11:00:00.000Z', ...over.payment } })
  for (const [id, product, qty] of [['order-x-1', 'product-a', 1], ['order-x-2', 'product-b', 2]] as const)
    store.data.vendors.set(id, { id, order_id: 'order-x', shop_id: 'shop', status: over.vendorStatus || 'awaiting_shipment', history: [{ status: 'awaiting_shipment' }], items: [{ productId: product, quantity: qty }] })
  store.data.stock.set('product-a', 4); store.data.stock.set('product-b', 1)
  intents.clear(); byKey.clear(); calls.length = 0
  intents.set('pi_x', { id: 'pi_x', object: 'payment_intent', amount: 3200, currency: 'usd', livemode: false, status: 'requires_payment_method', client_secret: 'secret_x', metadata: { order_id: 'order-x' } })
}
const reservations = () => createReservationService(store, stripe as any, () => store.clock)
const released = () => store.data.orders.get('order-x').payment
const signedEvent = (type: string, id: string, status: string) => JSON.stringify({ id, type, livemode: false, data: { object: { id: 'pi_x', amount: 3200, amount_received: status === 'succeeded' ? 3200 : 0,
  currency: 'usd', latest_charge: 'ch_x', status, metadata: { order_id: 'order-x' } } } })
const webhook = () => createStripeWebhookProcessor(store, async () => true, async () => {}, () => store.clock, stripe as any)

describe('reservation expiry', () => {
  beforeEach(() => reservation())
  test('an abandoned intent is cancelled at Stripe, then stock and shop orders are released once', async () => {
    expect(await reservations().expire()).toEqual([{ orderId: 'order-x', action: 'released' }])
    const cancel = calls.find(c => c.path === '/payment_intents/pi_x/cancel')!
    expect(cancel.key).toBe('vb-order-order-x-expire-pi_x-v1'); expect(cancel.params).toEqual({ cancellation_reason: 'abandoned' })
    expect(released()).toMatchObject({ status: 'failed', releaseReason: 'reservation_expired' }); expect(released().stockReleasedAt).toBeString()
    expect(store.data.stock.get('product-a')).toBe(5); expect(store.data.stock.get('product-b')).toBe(3)
    expect([...store.data.vendors.values()].map(v => v.status)).toEqual(['cancelled', 'cancelled'])
    calls.length = 0
    expect(await reservations().expire()).toEqual([]); expect(calls).toHaveLength(0)
    await webhook()(signedEvent('payment_intent.canceled', 'evt_late_cancel', 'canceled'), 't=1,v1=x') // Stripe's own event arrives later
    expect(store.data.stock.get('product-a')).toBe(5); expect(store.data.vendors.get('order-x-1').history).toHaveLength(2)
  })
  test('a reservation before its expiry is never touched', async () => {
    store.clock = Date.parse('2026-11-09T10:59:59.000Z')
    expect(await reservations().expire()).toEqual([]); expect(calls).toHaveLength(0); expect(store.data.stock.get('product-a')).toBe(4)
  })
  test('a legacy reservation without an expiry uses created_at plus the configured minutes', async () => {
    delete store.data.orders.get('order-x').payment.reservationExpiresAt
    store.clock = Date.parse('2026-11-09T10:59:00.000Z'); expect(await reservations().expire()).toEqual([])
    store.clock = Date.parse('2026-11-09T11:00:00.000Z'); expect((await reservations().expire())[0].action).toBe('released')
  })
  test.each(['succeeded', 'processing'])('a %s payment is left for its webhook and never released', async status => {
    intents.get('pi_x').status = status
    expect(await reservations().expire()).toEqual([{ orderId: 'order-x', action: 'payment_in_progress' }])
    expect(calls.some(c => c.path.endsWith('/cancel'))).toBe(false); expect(released().status).toBe('requires_payment'); expect(store.data.stock.get('product-a')).toBe(4)
  })
  test('a late payment after expiry ran but before cancellation completes is paid, not released', async () => {
    onCancel = id => { intents.get(id).status = 'succeeded'; throw providerError(false, 'PAYMENT_INTENT_UNEXPECTED_STATE') }
    expect((await reservations().expire())[0].action).toBe('retry'); expect(store.data.stock.get('product-a')).toBe(4)
    await webhook()(signedEvent('payment_intent.succeeded', 'evt_paid', 'succeeded'), 't=1,v1=x')
    expect(released().status).toBe('paid'); onCancel = null
    expect(await reservations().expire()).toEqual([]); expect(store.data.stock.get('product-a')).toBe(4)
  })
  test('an uncertain cancellation keeps the hold for the next run', async () => {
    onCancel = () => { throw providerError(true, 'PROVIDER_TIMEOUT') }
    expect((await reservations().expire())[0].action).toBe('retry'); expect(released().status).toBe('requires_payment')
    onCancel = null
    expect(await reservations().expire()).toEqual([]) // durable backoff prevents immediate hot-loop retries
    store.clock += 60_000
    expect((await reservations().expire())[0].action).toBe('released')
  })
  test('concurrent expiry workers release stock exactly once', async () => {
    const svc = reservations()
    const results = await Promise.all([svc.expire(), svc.expire(), reservations().expire()])
    expect(results.flat().filter(r => r.action === 'released')).toHaveLength(1)
    expect(store.data.stock.get('product-a')).toBe(5); expect(store.data.vendors.get('order-x-2').history).toHaveLength(2)
  })
  test('a cancellation webhook that lands between Stripe cancel and the release is not applied twice', async () => {
    onCancel = id => { intents.get(id).status = 'canceled'; return null }
    const svc = createReservationService(store, (async (...args: any[]) => {
      const r = await (stripe as any)(...args)
      if (String(args[0]).endsWith('/cancel')) await webhook()(signedEvent('payment_intent.canceled', 'evt_between', 'canceled'), 't=1,v1=x')
      return r
    }) as any, () => store.clock)
    expect(await svc.expire()).toEqual([{ orderId: 'order-x', action: 'none' }])
    expect(store.data.stock.get('product-a')).toBe(5); expect(store.data.stock.get('product-b')).toBe(3); expect(store.data.vendors.get('order-x-1').history).toHaveLength(2)
  })
  test('an intent that does not match the order is flagged for review and never released', async () => {
    intents.get('pi_x').amount = 1
    expect(await reservations().expire()).toEqual([{ orderId: 'order-x', action: 'needs_reconciliation' }])
    expect(released().reconciliationRequired).toBe(true); expect(released().status).toBe('requires_payment'); expect(store.data.stock.get('product-a')).toBe(4)
    expect(await reservations().expire()).toEqual([]) // flagged orders leave the expiry queue
  })
  test('a shop order already past an open state is never restocked', async () => {
    reservation({ vendorStatus: 'shipped' })
    expect((await reservations().expire())[0].action).toBe('needs_reconciliation')
    expect(released().reconciliationRequired).toBe(true); expect(store.data.stock.get('product-a')).toBe(4)
  })
})

describe('reservation expiry for intents that were never linked', () => {
  beforeEach(() => { reservation(); delete store.data.orders.get('order-x').payment.intentId; intents.clear() })
  test('the lost intent is recovered by replaying the exact checkout request, linked, cancelled and released', async () => {
    const lost = stripeCreateWithoutAnswer(paymentIntentParams(store.data.orders.get('order-x')), paymentIntentKey('order-x'))
    calls.length = 0
    expect((await reservations().expire())[0].action).toBe('released')
    const create = calls[0]
    expect(create).toMatchObject({ path: '/payment_intents', method: 'POST', key: paymentIntentKey('order-x') })
    expect(create.params).toEqual(paymentIntentParams({ id: 'order-x', email: 'buyer@example.test', total_cents: 3200 }))
    expect(released().intentId).toBe(lost.id); expect(intents.size).toBe(1); expect(intents.get(lost.id).status).toBe('canceled')
    expect(store.data.stock.get('product-a')).toBe(5)
  })
  test('if no intent existed, the replayed one is cancelled before release, so nothing stays payable', async () => {
    expect((await reservations().expire())[0].action).toBe('released')
    expect(intents.size).toBe(1); expect([...intents.values()][0].status).toBe('canceled')
  })
  test('a definitive rejection of the replay releases the reservation', async () => {
    onCreate = () => { throw providerError(false, 'PARAMETER_INVALID') }
    expect((await reservations().expire())[0].action).toBe('released'); expect(released().releaseReason).toBe('payment_setup_rejected')
  })
  test('an uncertain replay keeps the hold for the next run', async () => {
    onCreate = () => { throw providerError(true, 'PROVIDER_TIMEOUT') }
    expect((await reservations().expire())[0].action).toBe('retry'); expect(released().status).toBe('requires_payment'); expect(store.data.stock.get('product-a')).toBe(4)
  })
})

describe('service guards', () => {
  beforeEach(() => reservation())
  test('expiry is disabled until payment safety is activated, before any read', async () => {
    config.paymentSafetyEnabled = false
    const before = store.transactions
    await expect(reservations().expire()).rejects.toMatchObject({ code: 'PAYMENT_SAFETY_DISABLED' })
    expect(store.transactions).toBe(before); expect(calls).toHaveLength(0)
  })
  test.each([0, 101, 2.5])('expiry rejects batch size %p', async limit => {
    await expect(reservations().expire(limit)).rejects.toThrow('between 1 and 100')
  })
  test('a definitive setup rejection never releases an order whose intent was linked meanwhile', async () => {
    expect(await reservations().setupRejected('order-x', 'PARAMETER_INVALID')).toBe('none')
    expect(released().status).toBe('requires_payment'); expect(store.data.stock.get('product-a')).toBe(4)
  })
  test('linking never replaces a different intent', async () => {
    expect((await reservations().linkIntent('order-x', 'pi_other')).result).toBe('conflict'); expect(released().intentId).toBe('pi_x')
    expect((await reservations().linkIntent('order-x', 'pi_x')).result).toBe('already_linked')
  })
})

describe('Phase 1.6 existing-order recovery and reconciliation', () => {
  const resume = async (id: string, key?: string) => {
    const r = await handle(new Request(`http://test/api/orders/${id}/payment`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) }))
    return { status: r.status, payload: await r.json() as any }
  }
  test('a reload resumes the same authorized order without creating another intent or stock hold', async () => {
    const first = await checkout(bag, { 'Idempotency-Key': KEY }), dto = first.payload.data
    calls.length = 0
    const replies = await Promise.all(Array.from({ length: 5 }, () => resume(dto.order.id, dto.accessKey)))
    expect(replies.map(r => r.status)).toEqual([200, 200, 200, 200, 200])
    expect(new Set(replies.map(r => r.payload.data.order.id))).toEqual(new Set([dto.order.id]))
    expect(replies[0].payload.data.payment).toEqual(dto.payment)
    expect(createCalls()).toHaveLength(0); expect(db.orders.size).toBe(1); expect(db.stock.get('product-a')).toBe(4)
  })
  test('missing and incorrect guest access keys are denied before provider work or state changes', async () => {
    const first = (await checkout()).payload.data; calls.length = 0
    for (const key of [undefined, 'wrong']) expect((await resume(first.order.id, key)).status).toBe(403)
    expect(calls).toHaveLength(0); expect(onlyOrder().payment.reconciliationRequired).toBeUndefined()
  })
  test('stale POST retry and resume both refuse to recreate a pruned unlinked attempt', async () => {
    const first = (await checkout(bag, { 'Idempotency-Key': KEY })).payload.data, raw = onlyOrder()
    delete raw.payment.intentId; raw.created_at = new Date(Date.now() - 25 * 3600_000).toISOString()
    byKey.clear(); calls.length = 0 // the provider forgot the key but the original intent could still exist
    const retry = await checkout(bag, { 'Idempotency-Key': KEY })
    expect(retry.status).toBe(409); expect(retry.payload.error.code).toBe('PAYMENT_RECONCILIATION_REQUIRED')
    const restored = await resume(first.order.id, first.accessKey)
    expect(restored.status).toBe(409); expect(restored.payload.error.code).toBe('PAYMENT_RECONCILIATION_REQUIRED')
    expect(calls).toHaveLength(0); expect(intents.size).toBe(1); expect(db.stock.get('product-a')).toBe(4)
  })
  test.each(['requires_payment', 'failed', 'paid'])('reconciliation takes priority over %s in the API', async status => {
    const first = (await checkout(bag, { 'Idempotency-Key': KEY })).payload.data
    Object.assign(onlyOrder().payment, { status, reconciliationRequired: true }); calls.length = 0
    for (const result of [await checkout(bag, { 'Idempotency-Key': KEY }), await resume(first.order.id, first.accessKey)]) {
      expect(result.status).toBe(409); expect(result.payload.error.code).toBe('PAYMENT_RECONCILIATION_REQUIRED')
    }
    expect(calls).toHaveLength(0)
  })
  test('failed without confirmed stock release is review; confirmed release alone permits expiry', async () => {
    const first = (await checkout(bag, { 'Idempotency-Key': KEY })).payload.data
    onlyOrder().payment.status = 'failed'
    expect((await resume(first.order.id, first.accessKey)).payload.error.code).toBe('PAYMENT_RECONCILIATION_REQUIRED')
    onlyOrder().payment.stockReleasedAt = new Date().toISOString()
    expect((await resume(first.order.id, first.accessKey)).payload.error.code).toBe('CHECKOUT_EXPIRED')
  })
  test.each(['processing', 'succeeded', 'requires_capture'])('%s resumes as waiting, without another confirmation secret', async status => {
    const first = (await checkout()).payload.data
    intents.get(onlyOrder().payment.intentId).status = status; calls.length = 0
    const result = await resume(first.order.id, first.accessKey)
    expect(result.status).toBe(200); expect(result.payload.data.payment).toEqual({ mode: 'stripe', status: 'processing' })
    expect(createCalls()).toHaveLength(0); expect(db.orders.size).toBe(1)
  })
  test('confirmed provider cancellation releases once and commits before returning expiry', async () => {
    const first = (await checkout()).payload.data
    intents.get(onlyOrder().payment.intentId).status = 'canceled'
    expect((await resume(first.order.id, first.accessKey)).payload.error.code).toBe('CHECKOUT_EXPIRED')
    expect(onlyOrder().payment.stockReleasedAt).toBeString(); expect(db.stock.get('product-a')).toBe(5)
    expect((await resume(first.order.id, first.accessKey)).payload.error.code).toBe('CHECKOUT_EXPIRED')
    expect(db.stock.get('product-a')).toBe(5)
  })
  test('internal scheduling and claim metadata never enters public order DTOs', async () => {
    const first = (await checkout()).payload.data
    Object.assign(onlyOrder().payment, { expiryLastAttemptAtMs: 1, expiryNextAttemptAtMs: 2, expiryClaimToken: 'private-claim', expiryAttemptCount: 3,
      paymentMonitor: { claimToken: 'private-monitor-claim', reason: 'PAYMENT_OUTCOME_UNRESOLVED', runId: 'private-monitor-run' } })
    const r = await handle(new Request(`http://test/api/orders/${first.order.id}?key=${first.accessKey}`))
    const payload = JSON.stringify(await r.json())
    for (const value of ['expiryLastAttemptAtMs', 'expiryNextAttemptAtMs', 'expiryClaimToken', 'expiryAttemptCount', 'private-claim', 'paymentMonitor', 'private-monitor-claim', 'private-monitor-run']) expect(payload).not.toContain(value)
  })
})

describe('Phase 1.6 durable expiry fairness and provider age cutoff', () => {
  beforeEach(() => reservation())
  test.each([PAYMENT_RECOVERY_WINDOW_MS, 24 * 3600_000, 72 * 3600_000])('unlinked age %p cannot make a provider call', async age => {
    const raw = store.data.orders.get('order-x'); delete raw.payment.intentId
    raw.created_at = new Date(store.clock - age).toISOString()
    expect((await reservations().expire())[0].action).toBe('needs_reconciliation')
    expect(calls).toHaveLength(0); expect(released().reconciliationRequired).toBe(true); expect(store.data.stock.get('product-a')).toBe(4)
  })
  test('age cutoff also applies to direct payment recovery, including corrupt/future creation dates', async () => {
    const raw = store.data.orders.get('order-x'); delete raw.payment.intentId
    for (const date of ['bad-date', new Date(store.clock + 3600_000).toISOString(), new Date(store.clock - PAYMENT_RECOVERY_WINDOW_MS).toISOString()]) {
      raw.created_at = date; delete raw.payment.reconciliationRequired
      await expect(reservations().checkout('order-x')).rejects.toMatchObject({ code: 'PAYMENT_RECONCILIATION_REQUIRED' })
    }
    expect(calls).toHaveLength(0)
  })
  test('linked old intents remain recoverable using GET only', async () => {
    store.data.orders.get('order-x').created_at = new Date(store.clock - 72 * 3600_000).toISOString()
    expect(await reservations().checkout('order-x')).toEqual({ mode: 'stripe', clientSecret: 'secret_x' })
    expect(calls.map(c => c.method)).toEqual(['GET'])
  })
  test('just inside the recovery window reuses the original provider key', async () => {
    const raw = store.data.orders.get('order-x'); delete raw.payment.intentId
    raw.created_at = new Date(store.clock - PAYMENT_RECOVERY_WINDOW_MS + 1).toISOString()
    await reservations().checkout('order-x')
    expect(createCalls()[0].key).toBe(paymentIntentKey('order-x'))
  })
  const append = (id: string, status = 'requires_payment_method') => {
    const template = store.data.orders.get('order-x'), intentId = 'pi_' + id.replaceAll('-', '_')
    store.data.orders.set(id, { ...structuredClone(template), id, payment: { provider: 'stripe', status: 'requires_payment', intentId, reservationExpiresAt: '2026-11-09T11:00:00.000Z' } })
    store.data.vendors.set(id + '-vo', { id: id + '-vo', order_id: id, status: 'awaiting_shipment', history: [], items: [{ productId: 'product-a', quantity: 1 }] })
    intents.set(intentId, { ...structuredClone(intents.get('pi_x')), id: intentId, status, metadata: { order_id: id } })
  }
  test('more stuck rows than the batch limit cannot starve an eligible reservation across worker restarts', async () => {
    intents.get('pi_x').status = 'processing'
    append('order-y', 'processing'); append('order-z')
    expect(await reservations().expire(1)).toEqual([{ orderId: 'order-x', action: 'payment_in_progress' }])
    expect(await reservations().expire(1)).toEqual([{ orderId: 'order-y', action: 'payment_in_progress' }])
    expect(await reservations().expire(1)).toEqual([{ orderId: 'order-z', action: 'released' }])
    expect(released().status).toBe('requires_payment'); expect(store.data.orders.get('order-z').payment.stockReleasedAt).toBeString()
  })
  test('refund-review rows cannot starve later reservations across restarted batch-one workers', async () => {
    append('order-y')
    store.data.orders.get('order-x').payment.refundReconciliationRequired = true
    for (let i = 0; i < 3; i++) await reservations().expire(1)
    expect(store.data.orders.get('order-y').payment.stockReleasedAt).toBeString()
    expect(released().stockReleasedAt).toBeUndefined()
    expect(calls.every(c => !c.path.includes('pi_x'))).toBe(true)
  })
  test('provider failures use durable backoff and cannot occupy every subsequent batch', async () => {
    append('order-y')
    onCancel = id => { if (id === 'pi_x') throw providerError(true, 'TIMEOUT'); return null }
    expect((await reservations().expire(1))[0].action).toBe('retry')
    expect((await reservations().expire(1))[0]).toEqual({ orderId: 'order-y', action: 'released' })
    expect(await reservations().expire(1)).toEqual([])
    store.clock += 60_000; expect((await reservations().expire(1))[0].action).toBe('retry')
    expect(released().expiryAttemptCount).toBe(2); expect(released().expiryNextAttemptAtMs).toBe(store.clock + 120_000)
  })
  test('steady new arrivals cannot indefinitely starve an older due retry', async () => {
    intents.get('pi_x').status = 'processing'
    await reservations().expire(1)
    store.clock += 900_000
    append('new-order'); store.data.orders.get('new-order').created_at = new Date(store.clock).toISOString()
    expect((await reservations().expire(1))[0].orderId).toBe('order-x')
    expect((await reservations().expire(1))[0].orderId).toBe('new-order')
  })
  test('unexpired evaluations schedule their due time without provider work or starving expired rows', async () => {
    append('order-y'); store.data.orders.get('order-x').payment.reservationExpiresAt = '2026-11-09T13:00:00.000Z'
    expect(await reservations().expire(1)).toEqual([]); expect(calls).toHaveLength(0)
    expect((await reservations().expire(1))[0]).toEqual({ orderId: 'order-y', action: 'released' })
    expect(released().expiryNextAttemptAtMs).toBe(Date.parse('2026-11-09T13:00:00.000Z'))
  })
  test('malformed expiry is quarantined without failing the batch', async () => {
    append('order-y'); released() // returns a fixture snapshot, mutate the actual stored order below
    store.data.orders.get('order-x').payment.reservationExpiresAt = 'invalid'
    expect(await reservations().expire(2)).toEqual([{ orderId: 'order-x', action: 'needs_reconciliation' }, { orderId: 'order-y', action: 'released' }])
    expect(released().reconciliationRequired).toBe(true)
  })
  test('a canceled intent followed by DB rollback is safely released by the next worker', async () => {
    store.failAudit = true
    expect((await reservations().expire())[0].action).toBe('retry')
    expect(intents.get('pi_x').status).toBe('canceled'); expect(store.data.stock.get('product-a')).toBe(4)
    store.clock += 60_000
    expect((await reservations().expire())[0].action).toBe('released'); expect(store.data.stock.get('product-a')).toBe(5)
  })
  test('an abandoned claim can be reclaimed; a delayed worker cannot overwrite its successor', async () => {
    let unblock!: () => void
    const slow = createReservationService(store, (async (...args: any[]) => {
      await new Promise<void>(resolve => { unblock = resolve })
      return (stripe as any)(...args)
    }) as any, () => store.clock)
    const first = slow.expire(1)
    while (!unblock) await Bun.sleep(0)
    expect(await reservations().expire(1)).toEqual([])
    store.clock += 120_000
    expect((await reservations().expire(1))[0].action).toBe('released')
    const paymentAfter = structuredClone(released()); unblock(); await first
    expect(released()).toEqual(paymentAfter); expect(store.data.stock.get('product-a')).toBe(5)
  })
  test('reconciliation arriving during provider I/O blocks returning a confirmation secret', async () => {
    const service = createReservationService(store, (async (...args: any[]) => {
      const result = await (stripe as any)(...args)
      store.data.orders.get('order-x').payment.reconciliationRequired = true
      return result
    }) as any, () => store.clock)
    await expect(service.checkout('order-x')).rejects.toMatchObject({ code: 'PAYMENT_RECONCILIATION_REQUIRED' })
    expect(store.data.stock.get('product-a')).toBe(4)
  })
})

describe('seller plan webhook events (lib/subscriptions.ts)', () => {
  const synced: [string, string][] = []
  const sync = async (id: string, at: Date) => { synced.push([id, at.toISOString()]); return id === 'sub_stale' ? 'stale' as const : 'applied' as const }
  const hook = () => createStripeWebhookProcessor(store, async () => true, async () => {}, () => store.clock, stripe as any, sync)
  const ev = (id: string, type: string, object: any, extra: any = {}) => JSON.stringify({ id, type, livemode: false, created: 1797000000, data: { object }, ...extra })
  beforeEach(() => { synced.length = 0 })
  test('subscription events re-sync the subscription by id, with the event time', async () => {
    expect(await hook()(ev('evt_sub_1', 'customer.subscription.updated', { id: 'sub_A', object: 'subscription', status: 'active' }), 'sig')).toEqual({ received: true })
    expect(synced).toEqual([['sub_A', new Date(1797000000 * 1000).toISOString()]])
    expect((await store.transaction(tx => tx.receipt('evt_sub_1')))?.outcome).toBe('processed')
  })
  test('a completed subscription checkout syncs its subscription; a payment-mode checkout is ignored', async () => {
    await hook()(ev('evt_cs_1', 'checkout.session.completed', { id: 'cs_1', mode: 'subscription', subscription: 'sub_B' }), 'sig')
    await hook()(ev('evt_cs_2', 'checkout.session.completed', { id: 'cs_2', mode: 'payment', subscription: null }), 'sig')
    expect(synced.map(s => s[0])).toEqual(['sub_B'])
    expect((await store.transaction(tx => tx.receipt('evt_cs_2')))?.outcome).toBe('ignored')
  })
  test('a stale snapshot is recorded as ignored; a replay does not sync again', async () => {
    await hook()(ev('evt_sub_2', 'customer.subscription.deleted', { id: 'sub_stale', object: 'subscription' }), 'sig')
    expect((await store.transaction(tx => tx.receipt('evt_sub_2')))?.outcome).toBe('ignored')
    await hook()(ev('evt_sub_2', 'customer.subscription.deleted', { id: 'sub_stale', object: 'subscription' }), 'sig')
    expect(synced).toHaveLength(1)
  })
  test('a subscription event from a connected account is refused', async () => {
    await expect(hook()(ev('evt_sub_3', 'customer.subscription.updated', { id: 'sub_C' }, { account: 'acct_seller' }), 'sig')).rejects.toMatchObject({ code: 'STRIPE_ACCOUNT_MISMATCH' })
    expect(synced).toHaveLength(0)
  })
  test('when the sync fails the receipt is rolled back, so Stripe retries', async () => {
    const failing = createStripeWebhookProcessor(store, async () => true, async () => {}, () => store.clock, stripe as any, async () => { throw Object.assign(new Error('x'), { status: 503, code: 'SUBSCRIPTION_NOT_LINKED' }) })
    await expect(failing(ev('evt_sub_4', 'customer.subscription.created', { id: 'sub_D' }), 'sig')).rejects.toMatchObject({ code: 'SUBSCRIPTION_NOT_LINKED' })
    expect(await store.transaction(tx => tx.receipt('evt_sub_4'))).toBeNull()
  })
})

describe('chargeback webhook events (lib/disputes.ts)', () => {
  const seen: [string, boolean][] = []
  const sync = async (id: string, at: Date) => 'applied' as const
  const disputes = async (d: any, live: boolean) => { seen.push([d.id, live]); return d.id === 'dp_unknown' ? 'ignored' as const : 'applied' as const }
  const hook = () => createStripeWebhookProcessor(store, async () => true, async () => {}, () => store.clock, stripe as any, sync, disputes)
  const ev = (id: string, type: string, object: any, extra: any = {}) => JSON.stringify({ id, type, livemode: false, created: 1797000000, data: { object }, ...extra })
  beforeEach(() => { seen.length = 0 })
  test('dispute events are recorded once; a replay does not record again', async () => {
    const body = ev('evt_dp_1', 'charge.dispute.created', { id: 'dp_A', charge: 'ch_A', amount: 5000, status: 'needs_response' })
    expect(await hook()(body, 'sig')).toEqual({ received: true })
    await hook()(body, 'sig')
    expect(seen).toEqual([['dp_A', false]])
    expect((await store.transaction(tx => tx.receipt('evt_dp_1')))?.outcome).toBe('processed')
  })
  test('a dispute that matches no order is kept as ignored', async () => {
    await hook()(ev('evt_dp_2', 'charge.dispute.closed', { id: 'dp_unknown', charge: 'ch_X', amount: 100, status: 'lost' }), 'sig')
    expect((await store.transaction(tx => tx.receipt('evt_dp_2')))?.outcome).toBe('ignored')
  })
  test('a dispute event from a connected account is refused', async () => {
    await expect(hook()(ev('evt_dp_3', 'charge.dispute.created', { id: 'dp_B', charge: 'ch_B', amount: 1 }, { account: 'acct_seller' }), 'sig')).rejects.toMatchObject({ code: 'STRIPE_ACCOUNT_MISMATCH' })
    expect(seen).toHaveLength(0)
  })
  test('before migration 0024 the receipt is rolled back, so Stripe retries', async () => {
    const failing = createStripeWebhookProcessor(store, async () => true, async () => {}, () => store.clock, stripe as any, sync, async () => { throw Object.assign(new Error('x'), { status: 503, code: 'DISPUTES_UNAVAILABLE' }) })
    await expect(failing(ev('evt_dp_4', 'charge.dispute.created', { id: 'dp_C', charge: 'ch_C', amount: 1 }), 'sig')).rejects.toMatchObject({ code: 'DISPUTES_UNAVAILABLE' })
    expect(await store.transaction(tx => tx.receipt('evt_dp_4'))).toBeNull()
  })
})
