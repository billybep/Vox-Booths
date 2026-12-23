import { stripeTestCredentialDigest } from '../src/lib/stripe-test-config'
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { fileURLToPath } from 'node:url'

// Synthetic fixtures only. The real DB and every external service are mocked before API import.
const config = {
  paymentSafetyEnabled: true, nodeEnv: 'test', stripeSecretKey: '', stripeWebhookSecret: '', allowUnpaidTestOrders: false,
  jwtSecret: 'payment-policy-unit-tests-only', accessTtlSec: 900, corsOrigins: ['http://test'], webUrl: 'http://test',
}
const persistedOrders = new Map<string, any>()
const persistedVendorOrders: any[] = []
const operations: string[] = []
const refundRows: any[] = []
let stock = 5
const quote = {
  shops: [{ shopId: 'shop-fixture', delivery: 'ship', processingDays: [1, 2], subtotalCents: 1000, shippingCents: 100, taxCents: 60,
    items: [{ productId: 'product-fixture', title: 'Test product', quantity: 1, unitCents: 1000, lineCents: 1000 }] }],
  errors: [], itemsCents: 1000, shippingCents: 100, taxCents: 60, totalCents: 1160,
}
const sql: any = (strings: TemplateStringsArray, ...values: any[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  operations.push(text)
  let result: any[] = []
  if (text.startsWith('select auth_session_active(')) { result = [{ active: values[1] === 'fixture-session' && values[0] === 'seller-fixture' }] }
  else if (text.startsWith('select * from users where id =')) {
    result = values[0] === 'seller-fixture' ? [{ id: 'seller-fixture', email: 'seller@example.test', full_name: 'Test Maker', role: 'seller', staff_role: null, shop_id: 'shop-fixture', status: 'active' }] : []
  } else if (text.startsWith('select * from shops where id =')) {
    result = values[0] === 'shop-fixture' ? [{ id: 'shop-fixture', owner_id: 'seller-fixture', name: 'Test shop', status: 'approved' }] : []
  } else if (text.startsWith('select order_id from vendor_orders')) {
    const vo = persistedVendorOrders.find(v => v.id === values[0] && (values.length < 2 || v.shop_id === values[1]))
    result = vo ? [{ order_id: vo.order_id }] : []
  } else if (text.startsWith('select * from vendor_orders where id =')) {
    const vo = persistedVendorOrders.find(v => v.id === values[0]); result = vo ? [vo] : []
  } else if (text.startsWith('select vo.*, o.payment, o.email')) {
    const vo = persistedVendorOrders.find(v => v.id === values[0] && v.shop_id === values[1])
    const o = vo && persistedOrders.get(vo.order_id)
    result = o ? [{ ...vo, payment: o.payment, email: o.email }] : []
  } else if (text.startsWith('update vendor_orders set status = ?, history = ? where id =')) {
    const vo = persistedVendorOrders.find(v => v.id === values[2])
    if (!vo) throw new Error('Unknown vendor order')
    Object.assign(vo, { status: values[0], history: values[1] })
  } else if (text.startsWith('select coalesce(sum(amount_cents),0) as total from refunds')) {
    result = [{ total: refundRows.filter(r => r.vendor_order_id === values[0]).reduce((a, r) => a + r.amount_cents, 0) }]
  } else if (text.startsWith('select * from seller_transfer_operations')) {
    result = []
  } else if (text.startsWith('insert into refunds')) {
    refundRows.push({ id: values[0], order_id: values[1], vendor_order_id: values[2], amount_cents: values[3], provider_ref: values[6] })
  } else if (text.startsWith('update vendor_orders set status =')) {
    const vo = persistedVendorOrders.find(v => v.id === values[4])
    if (!vo) throw new Error('Unknown vendor order')
    Object.assign(vo, { status: values[0], carrier: values[1], tracking: values[2], history: values[3] })
    result = [vo]
  } else if (text.startsWith('select pa.*, s.status as shop_status from payout_accounts')) {
    result = [{ status: 'active', stripe_account_id: 'acct_mocked_test', shop_status: 'approved' }]
  } else if (text.startsWith('insert into orders')) {
    const [id, buyer_id, email, access_key, contact, address, items_cents, shipping_cents, tax_cents, total_cents, payment] = values
    persistedOrders.set(id, { id, buyer_id, email, access_key, contact, address, items_cents, shipping_cents, tax_cents, total_cents, payment, created_at: new Date().toISOString() })
  } else if (text.startsWith('insert into vendor_orders')) {
    const [id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, history] = values
    persistedVendorOrders.push({ id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, history })
  } else if (text.startsWith('select id, stock, variants from products')) {
    result = [{ id: 'product-fixture', stock, variants: null }]
  } else if (text.startsWith('update products set stock')) {
    stock = values[0]
  } else if (text.startsWith('select payment from orders')) {
    result = [{ payment: persistedOrders.get(values[0]).payment }]
  } else if (text.startsWith('update orders set payment')) {
    persistedOrders.get(values[1]).payment = values[0]
  } else if (text.startsWith('select * from orders')) {
    const o = persistedOrders.get(values[0]); result = o ? [o] : []
  } else if (text.startsWith('select vo.*, json_build_object')) {
    result = persistedVendorOrders.filter(v => v.order_id === values[0]).map(v => ({ ...v, shop_json: { id: v.shop_id, name: 'Test shop' } }))
  } else if (text.startsWith('select * from refunds') || text.startsWith('select vendor_order_id, product_id from reviews')) {
    result = []
  } else if (text.startsWith('select u.email from shops')) {
    result = []
  } else if (text.startsWith("select to_regclass('shipments')")) {
    result = [{ labels: false }] // a database before migration 0022
  } else {
    throw new Error(`Unexpected fixture SQL: ${text}`)
  }
  return Promise.resolve(structuredClone(result))
}
// Model the serialization guaranteed by the handler's parent/vendor row locks.
let transactionTail = Promise.resolve()
sql.begin = async (fn: (tx: any) => Promise<unknown>) => {
  const previous = transactionTail
  let release!: () => void
  transactionTail = new Promise<void>(resolve => { release = resolve })
  await previous
  operations.push('BEGIN')
  try { return await fn(sql) } finally { release() }
}
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }
// Refunds answer like Stripe (amount and metadata echoed); tests can swap the reply to model timeouts or rejections.
const refundReply = (params: any): any => ({ id: 're_mocked_test', object: 'refund', status: 'succeeded', amount: params.amount, metadata: params.metadata })
let onRefund = refundReply
const stripe = mock(async (path: string, params: any, ..._rest: any[]) => {
  operations.push('STRIPE ' + path)
  return path === '/refunds' ? onRefund(params) : { id: 'pi_mocked_test', client_secret: 'mocked-client-secret', amount: params.amount, currency: params.currency, metadata: params.metadata, payment_method_types: params.allowed_payment_method_types || ['card'], livemode: false, status: 'requires_payment_method' }
})
const sendMail = mock(async () => {})
const audit = mock(async () => {})
const getSettings = mock(async () => ({ platformFeeRate: 0.05 }))
const buildQuote = mock(async () => structuredClone(quote))
const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in payment unit tests') })
Object.assign(config,{stripeTestPublishableKey:'pk_test_fixture',stripeTestAccountId:'acct_fixture'})
Object.defineProperty(config,'stripeTestCredentialDigest',{get:()=>stripeTestCredentialDigest({stripeSecretKey:config.stripeSecretKey,stripeWebhookSecret:config.stripeWebhookSecret,stripeTestPublishableKey:'pk_test_fixture',stripeTestAccountId:'acct_fixture'})})
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({ sql, uid: () => 'fixture-id', audit, getSettings, DEFAULT_SETTINGS: {}, j: (v: unknown) => v, textArray: (v: unknown) => v }))
mock.module('../src/lib/quote', () => ({ buildQuote }))
mock.module('../src/lib/services', () => ({
  stripe, stripeEnabled: () => !!config.stripeSecretKey, sendMail, mailLayout: (_title: string, body: string) => body,
  storeFile: forbiddenExternal, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
// This route-contract suite mocks the durable service boundary. The actual service
// and transaction/recovery behavior are exercised in durable-payments.cases.ts.
const queuedTransfers = new Map<string, any>(), completedTransfers = new Set<string>()
mock.module('../src/lib/transfers', () => ({
  enqueueSellerTransfer: async (_tx: any, vo: any, payment: any) => { if (payment.provider === 'stripe') queuedTransfers.set(vo.id, vo) },
  processSellerTransfer: async (id: string) => {
    const vo = queuedTransfers.get(id)
    if (vo && !completedTransfers.has(id)) {
      completedTransfers.add(id)
      await stripe('/transfers', { amount: vo.payout_cents, destination: 'acct_mocked_test', source_transaction: 'ch_mocked_test' })
    }
  },
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')
const { signAccess } = await import('../src/lib/auth')
const { ApiError } = await import('../src/lib/http')
const body = { items: quote.shops[0].items, contact: { email: 'buyer@example.test', fullName: 'Fixture Buyer' },
  address: { line1: '1 Test Street', city: 'Test City', state: 'VA', zip: '22314' } }

beforeEach(() => {
  Object.assign(config, { paymentSafetyEnabled: true, nodeEnv: 'test', stripeSecretKey: '', stripeWebhookSecret: '', allowUnpaidTestOrders: false })
  queuedTransfers.clear(); completedTransfers.clear();
  persistedOrders.clear(); persistedVendorOrders.length = 0; operations.length = 0; refundRows.length = 0; onRefund = refundReply; stock = 5; transactionTail = Promise.resolve()
  for (const fn of [stripe, sendMail, audit, getSettings, buildQuote, forbiddenExternal]) fn.mockClear()
})
afterEach(async () => { await Bun.sleep(0); expect(forbiddenExternal).not.toHaveBeenCalled() })
async function createOrder(extra: Record<string, unknown> = {}) {
  const response = await handle(new Request('http://test/api/orders', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...extra }),
  }))
  return { status: response.status, payload: await response.json() as any }
}
function expectDisabled(result: { status: number; payload: any }) {
  expect(result.status).toBe(503)
  expect(result.payload.error.code).toBe('PAYMENTS_NOT_CONFIGURED'); expect(result.payload.data).toBeUndefined()
  expect(operations).toEqual([]); expect(persistedOrders.size).toBe(0); expect(persistedVendorOrders).toEqual([]); expect(stock).toBe(5)
  for (const fn of [stripe, sendMail, audit, getSettings, buildQuote]) expect(fn).not.toHaveBeenCalled()
}

describe('checkout fails closed before any side effects', () => {
  test.each(['production', 'staging', 'development', 'test'])('missing credentials disable %s checkout by default', async nodeEnv => {
    config.nodeEnv = nodeEnv; expectDisabled(await createOrder())
  })
  test.each(['production', 'staging', 'preview'])('the test override cannot enable no-charge checkout in %s', async nodeEnv => {
    Object.assign(config, { nodeEnv, allowUnpaidTestOrders: true }); expectDisabled(await createOrder())
  })
  test.each([
    { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: '' },
    { stripeSecretKey: '', stripeWebhookSecret: 'whsec_fixture' },
    { stripeSecretKey: '   ', stripeWebhookSecret: '\t' },
  ])('partial or blank configuration never silently falls back: %p', async credentials => {
    Object.assign(config, credentials, { allowUnpaidTestOrders: true }); expectDisabled(await createOrder())
  })
  test('request fields cannot opt into no-charge mode', async () => {
    expectDisabled(await createOrder({ allowUnpaidTestOrders: true, payment: { mode: 'none', status: 'paid' } }))
  })
  test('quotes remain available while payment configuration is missing', async () => {
    const response = await handle(new Request('http://test/api/checkout/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: body.items }) }))
    expect(response.status).toBe(200); expect((await response.json() as any).data.totalCents).toBe(1160)
    expect(operations).toEqual([]); expect(stripe).not.toHaveBeenCalled()
  })
})

describe('successful checkout contract stays stable', () => {
  test.each(['production', 'development', 'test'])('configured %s checkout requires payment and returns the Stripe DTO', async nodeEnv => {
    Object.assign(config, { nodeEnv, stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture', allowUnpaidTestOrders: true })
    const r = await createOrder()
    expect(r.status).toBe(201); expect(Object.keys(r.payload.data).sort()).toEqual(['order', 'accessKey', 'payment'].sort())
    expect(r.payload.data.payment).toEqual({ mode: 'stripe', clientSecret: 'mocked-client-secret' })
    expect(r.payload.data.order.payment).toEqual({ status: 'requires_payment', provider: 'stripe', intentId: 'pi_mocked_test' })
    expect(r.payload.data.order.totalCents).toBe(1160); expect(r.payload.data.order._accessKey).toBeUndefined()
    expect(r.payload.data.order.vendorOrders).toHaveLength(1); expect(stock).toBe(4)
    expect(stripe).toHaveBeenCalledTimes(1); expect(stripe.mock.calls[0]?.[0]).toBe('/payment_intents')
    expect(stripe.mock.calls[0]?.[1].amount).toBe(1160); expect(sendMail).not.toHaveBeenCalled()
    expect(JSON.stringify(r.payload)).not.toContain('sk_test_fixture'); expect(JSON.stringify(r.payload)).not.toContain('whsec_fixture')
  })
  test.each(['development', 'test'])('explicit %s no-charge mode retains the existing none DTO', async nodeEnv => {
    Object.assign(config, { nodeEnv, allowUnpaidTestOrders: true })
    const r = await createOrder(); await Bun.sleep(0)
    expect(r.status).toBe(201); expect(r.payload.data.payment).toEqual({ mode: 'none' })
    expect(r.payload.data.order.payment.status).toBe('paid'); expect(r.payload.data.order.payment.provider).toBe('none')
    expect(stripe).not.toHaveBeenCalled(); expect(stock).toBe(4)
  })
})

describe('actual server environment parsing', () => {
  test.each([
    ['development', undefined, false], ['test', 'true', true], ['development', 'true', true],
    ['production', 'true', false], ['staging', 'true', false], ['test', 'false', false], ['test', '1', false],
  ])('%s with ALLOW_UNPAID_TEST_ORDERS=%s yields %s', async (nodeEnv, setting, expected) => {
    // Fresh process: bypass this suite's env mock and inspect only nonsecret booleans.
    const child = Bun.spawn([process.execPath, '--eval', "import { env } from './src/lib/env'; console.log(JSON.stringify({ allowed: env.allowUnpaidTestOrders }));"], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, NODE_ENV: nodeEnv!, DATABASE_URL: 'postgres://vb_app:synthetic@db.example.test/postgres', DATABASE_SCHEMA: 'voxbazaar', DATABASE_SSL_MODE: 'verify-full', JWT_SECRET: 'configuration-test-only-0123456789abcdef', STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', ALLOW_UNPAID_TEST_ORDERS: setting ?? '' },
      stdout: 'pipe', stderr: 'pipe',
    })
    const [output, , code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect(code).toBe(0); expect(JSON.parse(output).allowed).toBe(expected)
  })
})


describe('seller fulfillment requires confirmed payment', () => {
  function fixture(payment: any, status = 'awaiting_shipment') {
    if (payment?.provider === 'stripe' && payment.status === 'paid') {
      config.stripeSecretKey ||= 'sk_test_fixture'; config.stripeWebhookSecret ||= 'whsec_fixture'
    }
    persistedOrders.set('order-fixture', { id: 'order-fixture', email: 'buyer@example.test', payment })
    persistedVendorOrders.length = 0
    persistedVendorOrders.push({ id: 'order-fixture-1', order_id: 'order-fixture', shop_id: 'shop-fixture',
      items: quote.shops[0].items, status, history: [], carrier: '', tracking: '', payout_cents: 1050,
      subtotal_cents: 1000, shipping_cents: 100, tax_cents: 60, delivery: 'ship', processing_days: [1, 2] })
  }
  async function patchOrder(patch: Record<string, unknown>, id = 'order-fixture-1') {
    const res = await handle(new Request('http://test/api/seller/orders/' + id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await signAccess('seller-fixture', 'fixture-session') }, body: JSON.stringify(patch),
    }))
    return { status: res.status, payload: await res.json() as any }
  }
  test.each(['requires_payment', 'processing', 'failed', 'cancelled', 'unknown', 'missing'])('%s payment blocks all seller mutations and side effects', async state => {
    Object.assign(config, { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture' })
    const actions = [
      { before: 'awaiting_shipment', patch: { status: 'shipped', carrier: 'USPS', tracking: 'test-tracking' } },
      { before: 'shipped', patch: { status: 'delivered' } },
      { before: 'preparing_pickup', patch: { status: 'ready_for_pickup' } },
      { before: 'ready_for_pickup', patch: { status: 'picked_up' } },
      { before: 'awaiting_shipment', patch: { status: 'cancelled' } },
      { before: 'awaiting_shipment', patch: { carrier: 'USPS', tracking: 'test-tracking' } },
      { before: 'awaiting_shipment', patch: {} },
    ]
    for (const action of actions) {
      fixture(state === 'missing' ? undefined : { status: state, provider: 'stripe', intentId: 'pi_mocked_test', chargeId: 'ch_mocked_test' }, action.before)
      const r = await patchOrder(action.patch)
      expect(r.status).toBe(409); expect(r.payload.error.code).toBe('PAYMENT_NOT_CONFIRMED'); expect(r.payload.data).toBeUndefined()
      expect(persistedVendorOrders[0].status).toBe(action.before); expect(persistedVendorOrders[0].history).toEqual([])
      expect(persistedVendorOrders[0].tracking).toBe(''); expect(stock).toBe(5)
    }
    expect(operations.some(q => /^(insert|update|delete) /i.test(q))).toBe(false)
    expect(stripe).not.toHaveBeenCalled(); expect(sendMail).not.toHaveBeenCalled(); expect(audit).not.toHaveBeenCalled()
  })
  test('paid shipment retains the seller order DTO and validates tracking', async () => {
    fixture({ status: 'paid', provider: 'stripe', chargeId: 'ch_mocked_test' })
    const invalid = await patchOrder({ status: 'shipped' })
    expect(invalid.status).toBe(422)
    const r = await patchOrder({ status: 'shipped', carrier: 'USPS', tracking: 'test-tracking' })
    expect(r.status).toBe(200); expect(r.payload.data.id).toBe('order-fixture-1')
    expect(r.payload.data.status).toBe('shipped'); expect(r.payload.data.tracking).toBe('test-tracking')
    expect(r.payload.data.history).toHaveLength(1); expect(stripe).not.toHaveBeenCalled()
    expect(operations.some(q => q.startsWith('select * from orders') && q.endsWith('for update'))).toBe(true)
    expect(operations.some(q => q.startsWith('select * from vendor_orders') && q.endsWith('for update'))).toBe(true)
  })
  test('paid orders still reject invalid status transitions', async () => {
    fixture({ status: 'paid', provider: 'stripe' })
    const r = await patchOrder({ status: 'delivered' })
    expect(r.status).toBe(409); expect(r.payload.error.code).toBe('INVALID_TRANSITION')
    expect(persistedVendorOrders[0].status).toBe('awaiting_shipment'); expect(stripe).not.toHaveBeenCalled()
  })
  test('another shop order remains inaccessible even when payment is pending', async () => {
    fixture({ status: 'requires_payment', provider: 'stripe' })
    persistedVendorOrders[0].shop_id = 'another-shop'
    expect((await patchOrder({ status: 'shipped', carrier: 'USPS', tracking: 'test-tracking' })).status).toBe(404)
    expect(stripe).not.toHaveBeenCalled(); expect(sendMail).not.toHaveBeenCalled()
  })

  test.each([
    ['shipped', 'delivered'], ['ready_for_pickup', 'picked_up'],
  ])('replaying %s -> %s sends only one seller transfer', async (before, after) => {
    Object.assign(config, { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture' })
    fixture({ status: 'paid', provider: 'stripe', chargeId: 'ch_mocked_test' }, before)
    for (let i = 0; i < 3; i++) {
      const r = await patchOrder({ status: after })
      expect(r.status).toBe(200); expect(r.payload.data.status).toBe(after)
    }
    expect(stripe).toHaveBeenCalledTimes(1)
    expect(stripe.mock.calls[0]?.[0]).toBe('/transfers')
    expect(stripe.mock.calls[0]?.[1]).toMatchObject({ amount: 1050, destination: 'acct_mocked_test', source_transaction: 'ch_mocked_test' })
    expect(persistedVendorOrders[0].history).toHaveLength(1)
  })
  test('simultaneous completion replays send one transfer with a modeled row lock', async () => {
    Object.assign(config, { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture' })
    fixture({ status: 'paid', provider: 'stripe', chargeId: 'ch_mocked_test' }, 'shipped')
    const replies = await Promise.all([patchOrder({ status: 'delivered' }), patchOrder({ status: 'delivered' }), patchOrder({ status: 'delivered' })])
    expect(replies.map(r => r.status)).toEqual([200, 200, 200])
    expect(stripe).toHaveBeenCalledTimes(1); expect(persistedVendorOrders[0].history).toHaveLength(1)
  })
  test('an already-completed legacy order does not trigger a new transfer on replay', async () => {
    Object.assign(config, { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture' })
    fixture({ status: 'paid', provider: 'stripe', chargeId: 'ch_mocked_test' }, 'delivered')
    expect((await patchOrder({ status: 'delivered' })).status).toBe(200)
    expect(stripe).not.toHaveBeenCalled(); expect(persistedVendorOrders[0].history).toEqual([])
  })
  test('tracking edits on a completed order do not create a transfer', async () => {
    Object.assign(config, { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture' })
    fixture({ status: 'paid', provider: 'stripe', chargeId: 'ch_mocked_test' }, 'delivered')
    const r = await patchOrder({ tracking: 'updated-tracking' })
    expect(r.status).toBe(200); expect(r.payload.data.tracking).toBe('updated-tracking'); expect(stripe).not.toHaveBeenCalled()
  })
  test('repeated shipped and ready-for-pickup statuses do not repeat notifications', async () => {
    for (const state of ['shipped', 'ready_for_pickup']) {
      fixture({ status: 'paid', provider: 'stripe' }, state)
      expect((await patchOrder({ status: state })).status).toBe(200)
    }
    expect(sendMail).not.toHaveBeenCalled(); expect(stripe).not.toHaveBeenCalled()
  })
  test('a repeated cancellation does not issue another refund or stock release', async () => {
    Object.assign(config, { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture' })
    fixture({ status: 'paid', provider: 'stripe', intentId: 'pi_mocked_test' }, 'cancelled')
    expect((await patchOrder({ status: 'cancelled' })).status).toBe(200)
    expect(stripe).not.toHaveBeenCalled(); expect(sendMail).not.toHaveBeenCalled(); expect(stock).toBe(5)
    expect(operations.some(q => q.startsWith('insert into refunds'))).toBe(false)
  })

  describe('seller cancellation commits only after the refund is confirmed', () => {
    const paidByCard = () => {
      Object.assign(config, { stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture' })
      fixture({ status: 'paid', provider: 'stripe', intentId: 'pi_mocked_test', chargeId: 'ch_mocked_test' })
    }
    const at = (marker: string) => operations.findIndex(q => q.startsWith(marker))
    test('the refund is sent with no transaction open, then status, stock and refund are recorded together', async () => {
      paidByCard()
      const r = await patchOrder({ status: 'cancelled' })
      expect(r.status).toBe(200); expect(r.payload.data.status).toBe('cancelled'); expect(r.payload.data.history).toHaveLength(1)
      expect(stripe).toHaveBeenCalledTimes(1)
      const [path, params, method, options] = stripe.mock.calls[0]!
      expect([path, params.amount, params.payment_intent, method]).toEqual(['/refunds', 1160, 'pi_mocked_test', 'POST'])
      expect(options.idempotencyKey).toStartWith('vb-refund-test-'); expect(params.metadata.refund_key).toBe(options.idempotencyKey)
      // Reserve (BEGIN ... pending refund), Stripe call, then a second transaction that records everything.
      expect(at('update orders set payment')).toBeLessThan(at('STRIPE /refunds'))
      expect(operations.lastIndexOf('BEGIN')).toBeGreaterThan(at('STRIPE /refunds'))
      expect(at('insert into refunds')).toBeGreaterThan(at('STRIPE /refunds')); expect(at('update products set stock')).toBeGreaterThan(at('STRIPE /refunds'))
      expect(stock).toBe(6); expect(refundRows).toMatchObject([{ amount_cents: 1160, provider_ref: 're_mocked_test' }])
      expect(persistedOrders.get('order-fixture').payment.pendingRefund).toBeUndefined()
      expect(sendMail).toHaveBeenCalledTimes(1)
    })
    test('a refund timeout leaves the order active, stocked and blocked for review', async () => {
      paidByCard(); onRefund = () => { throw new Error('Fixture provider timeout') }
      const r = await patchOrder({ status: 'cancelled' })
      expect(r.status).toBe(502); expect(r.payload.error.code).toBe('REFUND_REQUIRES_RECONCILIATION')
      expect(persistedVendorOrders[0]).toMatchObject({ status: 'awaiting_shipment', history: [] }); expect(stock).toBe(5)
      expect(refundRows).toEqual([]); expect(sendMail).not.toHaveBeenCalled()
      expect(persistedOrders.get('order-fixture').payment.refundReconciliationRequired).toBe(true)
      const ship = await patchOrder({ status: 'shipped', carrier: 'USPS', tracking: 'test-tracking' })
      expect(ship.status).toBe(409); expect(ship.payload.error.code).toBe('PAYMENT_RECONCILIATION_REQUIRED')
    })
    test('a definitive provider rejection leaves the order active and retryable', async () => {
      paidByCard(); onRefund = () => { throw Object.assign(new ApiError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider request could not be confirmed.'), { uncertain: false }) }
      const r = await patchOrder({ status: 'cancelled' })
      expect(r.status).toBe(502); expect(r.payload.error.code).toBe('PAYMENT_PROVIDER_ERROR')
      expect(persistedVendorOrders[0].status).toBe('awaiting_shipment'); expect(stock).toBe(5)
      expect(persistedOrders.get('order-fixture').payment).not.toHaveProperty('pendingRefund')
      onRefund = refundReply
      expect((await patchOrder({ status: 'cancelled' })).payload.data.status).toBe('cancelled'); expect(stock).toBe(6)
    })
    test('simultaneous cancellation requests refund once and restore stock once', async () => {
      // The provider replies slowly, so the second request arrives while the first refund is in flight.
      paidByCard(); onRefund = (params: any) => new Promise(resolve => setTimeout(() => resolve(refundReply(params)), 25))
      const replies = await Promise.all([patchOrder({ status: 'cancelled' }), patchOrder({ status: 'cancelled' })])
      expect(replies.map(r => r.status).sort()).toEqual([200, 409])
      expect(replies.find(r => r.status === 409)!.payload.error.code).toBe('REFUND_IN_PROGRESS')
      expect(stripe).toHaveBeenCalledTimes(1); expect(refundRows).toHaveLength(1); expect(stock).toBe(6)
    })
    test('test-mode orders cancel in one transaction without calling Stripe', async () => {
      Object.assign(config, { allowUnpaidTestOrders: true })
      fixture({ status: 'paid', provider: 'none' })
      const r = await patchOrder({ status: 'cancelled' })
      expect(r.status).toBe(200); expect(r.payload.data.status).toBe('cancelled')
      expect(stripe).not.toHaveBeenCalled(); expect(stock).toBe(6); expect(refundRows).toMatchObject([{ amount_cents: 1160, provider_ref: '' }])
      expect(operations.filter(q => q === 'BEGIN')).toHaveLength(1)
    })
  })

  test('real-payment fulfillment stays disabled until migration activation', async () => {
    Object.assign(config,{stripeSecretKey:'sk_test_fixture',stripeWebhookSecret:'whsec_fixture',paymentSafetyEnabled:false})
    fixture({status:'paid',provider:'stripe',chargeId:'ch_mocked_test'})
    const r=await patchOrder({status:'shipped',carrier:'USPS',tracking:'test-tracking'})
    expect(r.status).toBe(503);expect(r.payload.error.code).toBe('PAYMENT_SAFETY_DISABLED')
    expect(persistedVendorOrders[0].status).toBe('awaiting_shipment');expect(stripe).not.toHaveBeenCalled()
  })
  test('legacy no-charge paid records cannot enable production fulfillment', async () => {
    Object.assign(config,{nodeEnv:'production',allowUnpaidTestOrders:true})
    fixture({status:'paid',provider:'none'})
    const r=await patchOrder({status:'shipped',carrier:'USPS',tracking:'test-tracking'})
    expect(r.status).toBe(409);expect(r.payload.error.code).toBe('PAYMENT_NOT_CONFIRMED')
    expect(persistedVendorOrders[0].status).toBe('awaiting_shipment');expect(stripe).not.toHaveBeenCalled()
  })
})
