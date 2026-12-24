import { stripeTestCredentialDigest } from '../src/lib/stripe-test-config'
import { beforeEach, describe, expect, mock, test } from 'bun:test'

// Imported only in the child process. All data is synthetic and in memory; unknown SQL fails.
const STATUSES = ['approved', 'pending', 'rejected', 'suspended'] as const
const config: any = {}
const users = new Map<string, any>()
const shops = new Map<string, any>()
const products = new Map<string, any>()
let removeDuringSave = false
const queries: { text: string; values: any[] }[] = []
let transactions = 0

const sql: any = (strings: TemplateStringsArray, ...values: any[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  queries.push({ text, values })
  let result: any[]
  if (text.startsWith('select auth_session_active(')) { result = [{ active: values[1] === 'fixture-session' && users.has(values[0]) && users.get(values[0]).status === 'active' }] }
  else if (text.startsWith('select * from users where id =')) result = users.has(values[0]) ? [users.get(values[0])] : []
  else if (text.startsWith('select * from shops where id =')) result = shops.has(values[0]) ? [shops.get(values[0])] : []
  else if (text.startsWith('select * from products where shop_id =') || text.startsWith('select vo.*, o.contact') || text.startsWith('select vo.* from vendor_orders')) result = []
  else if (text.startsWith('select * from payout_accounts where shop_id =')) result = [{ shop_id: values[0], ...payoutRow }]
  else if (text.startsWith('update payout_accounts set')) result = []
  else if (text.startsWith('select 1 from categories')) {
    // Models an admin removal landing between the seller's read and write.
    if (removeDuringSave) products.get('product-a').status = 'removed'
    result = [{ '?column?': 1 }]
  }
  else if (text.startsWith('select * from products where id =')) {
    const p = products.get(values[0]); result = p && p.shop_id === values[1] ? [p] : []
  }
  else if (text.startsWith('update products set title =')) {
    // Mirrors the compare-and-set WHERE clause: id, shop, not removed, and the version the client loaded.
    const p = products.get(values[16]), version: Date = values[18]
    if (!(version instanceof Date)) throw new Error('The update must always compare a version')
    if (p && p.shop_id === values[17] && p.status !== 'removed' && p.updated_at.getTime() === version.getTime()) {
      Object.assign(p, { title: values[0], stock: values[6], variants: values[10], status: values[15], updated_at: new Date(p.updated_at.getTime() + 1000) }); result = [p]
    } else result = []
  }
  else if (text.startsWith('select status from products where id =')) result = products.has(values[0]) ? [{ status: products.get(values[0]).status }] : []
  else if (text.startsWith('select 1 from shops where slug =')) result = []
  else if (text.startsWith('update shops set slug =')) result = [shops.get(values.at(-1))]
  else if (text.startsWith('update shops set shipping =')) result = []
  else if (text.startsWith('select verification_status from submit_verification(')) result = [{ verification_status: 'submitted' }]
  else if (text.startsWith('select * from verifications where shop_id =') || text.startsWith('select r.*, p.title as product_title from reviews')) result = []
  else if (text.startsWith('update reviews set reply =')) result = [{ id: values[1], product_id: 'product-a', shop_id: values[2], author_name: 'Buyer B.', rating: 5, body: 'Lovely', reply: values[0], created_at: '2026-11-02T00:00:00Z' }]
  else if (text.startsWith('select t.*, s.name as shop_name, ou.email as owner_email, s.status as shop_status from threads')) {
    const shopId = 'shop-' + String(values[0]).replace('thread-', '')
    result = shops.has(shopId) ? [{ id: values[0], shop_id: shopId, buyer_email: 'buyer@example.test', buyer_name: 'Buyer', product_id: null, product_title: null,
      messages: [{ from: 'buyer', body: 'Question', at: '2026-11-02T00:00:00Z', buyerUserId: 'buyer-a' }], updated_at: '2026-11-02T00:00:00Z',
      shop_name: shops.get(shopId).name, owner_email: 'maker@example.test', shop_status: shops.get(shopId).status }] : []
  }
  else if (text.startsWith('update threads set messages =')) result = [{ id: values[1], shop_id: 'shop-approved', buyer_email: 'buyer@example.test', buyer_name: 'Buyer', product_id: null, product_title: null, messages: [], updated_at: '2026-11-02T00:00:00Z' }]
  else if (text.startsWith('select 1 from products where slug =')) result = []
  else if (text.startsWith("select value from settings where key = 'payoutHold'")) result = []   // new-seller payout hold: off
  else if (text.startsWith('insert into products')) result = [{ id: values[0], slug: values[1], shop_id: values[2], title: values[3], status: values.at(-1), images: [], tags: [] }]
  else throw new Error(`Unexpected fixture SQL: ${text}`)
  return Promise.resolve(structuredClone(result))
}
// Fulfilment starts with a locked transaction; reaching it means the shop gate was passed.
sql.begin = async () => { transactions++; throw new Error('fixture: transaction reached') }
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }
const audit = mock(async () => {})
const stripe = mock(async (path: string) => path === '/accounts' ? { id: 'acct_mocked_test' } : { url: 'https://connect.stripe.test/onboarding' })
const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in this suite') })
let payoutRow: { status: string; stripe_account_id: string | null } = { status: 'not_connected', stripe_account_id: null }
const refreshConnectStatus = mock(async (): Promise<string | null> => null)
const storeFile = mock(async (_file: File, key: string) => `https://api.example.test/uploads/${key.replace(/\//g, '_')}`)
Object.assign(config,{stripeTestPublishableKey:'pk_test_fixture',stripeTestAccountId:'acct_fixture'})
Object.defineProperty(config,'stripeTestCredentialDigest',{get:()=>stripeTestCredentialDigest({stripeSecretKey:config.stripeSecretKey,stripeWebhookSecret:config.stripeWebhookSecret,stripeTestPublishableKey:'pk_test_fixture',stripeTestAccountId:'acct_fixture'})})
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_fixture`, audit, getSettings: async () => ({ platformFeeRate: 0.05 }), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/connect-onboarding', () => ({ refreshConnectStatus, startConnectOnboarding: async () => { const {requirePaymentSafety}=await import('../src/lib/payment-policy'); requirePaymentSafety(); await stripe('/accounts'); return stripe('/account_links') } }))
mock.module('../src/lib/services', () => ({
  stripe, stripeEnabled: () => !!config.stripeSecretKey, sendMail: mock(async () => {}), mailLayout: (_t: string, body: string) => body,
  storeFile, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')
const { signAccess } = await import('../src/lib/auth')

const LOCAL_TEST_MODE = { nodeEnv: 'test', allowUnpaidTestOrders: true, stripeSecretKey: '', stripeWebhookSecret: '', paymentSafetyEnabled: false }
beforeEach(() => {
  for (const k of Object.keys(config)) delete config[k]
  Object.assign(config, { publicUrl: 'https://api.example.test', mediaUrlAllowlist: ['https://img.example.test'], stripeTestPublishableKey:'pk_test_fixture',stripeTestAccountId:'acct_fixture',jwtSecret: 'shop-status-unit-tests-only', accessTtlSec: 900, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test', cookieSameSite: 'Lax', cookieSecure: false }, LOCAL_TEST_MODE)
  users.clear(); shops.clear(); products.clear(); removeDuringSave = false; queries.length = 0; transactions = 0; audit.mockClear(); stripe.mockClear(); forbiddenExternal.mockClear(); storeFile.mockClear()
  for (const status of [...STATUSES, 'unknown']) {
    users.set(`seller-${status}`, { id: `seller-${status}`, email: `${status}@example.test`, full_name: 'Test Maker', role: 'seller', staff_role: null, shop_id: `shop-${status}`, status: 'active' })
    shops.set(`shop-${status}`, { id: `shop-${status}`, slug: `shop-${status}`, owner_id: `seller-${status}`, name: `Shop ${status}`, status: status === 'unknown' ? undefined : status, shipping: { flatRateCents: 500 }, policies: {} })
  }
})

async function call(status: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${await signAccess(`seller-${status}`, 'fixture-session')}` }
  if (body) headers['content-type'] = 'application/json'
  const res = await handle(new Request('http://api.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }))
  return { status: res.status, json: await res.json() as any }
}
const touched = (prefix: string) => queries.some(q => q.text.startsWith(prefix))
// A draft: publishing needs 3 photos (lib/listing-rules.ts, tested on its own); these cases are about other rules.
const listing = { title: 'Hand-thrown mug', category: 'ceramics', priceCents: 2500, images: ['https://img.example.test/mug.jpg'], stock: 3, status: 'draft' }

describe('shop status enforcement (D5)', () => {
  test.each(STATUSES)('a %s seller keeps read-only access to their own shop data', async (status) => {
    for (const path of ['/api/seller/shop', '/api/seller/products', '/api/seller/orders', '/api/seller/payouts']) {
      const res = await call(status, 'GET', path)
      expect(res.status, path).toBe(200)
    }
  })
  test.each([['approved', 201], ['pending', 201], ['rejected', 403], ['suspended', 403]] as const)('creating a listing as a %s shop returns %d', async (status, code) => {
    const res = await call(status, 'POST', '/api/seller/products', listing)
    expect(res.status).toBe(code)
    if (code === 403) { expect(res.json.error.code).toBe('SHOP_NOT_ACTIVE'); expect(touched('insert into products')).toBe(false) }
  })
  test.each(['rejected', 'suspended'])('a %s shop cannot edit or delete listings', async (status) => {
    for (const [method, body] of [['PUT', listing], ['DELETE', undefined]] as const) {
      const res = await call(status, method, '/api/seller/products/product-a', body)
      expect(res.status).toBe(403); expect(res.json.error.code).toBe('SHOP_NOT_ACTIVE')
    }
    expect(queries.some(q => q.text.includes('products') || q.text.includes('vendor_orders'))).toBe(false)
  })
  test.each([['approved', true], ['pending', false], ['rejected', false], ['suspended', false]] as const)('order fulfilment as a %s shop reaches the order transaction: %p', async (status, allowed) => {
    const res = await call(status, 'PATCH', '/api/seller/orders/vo-a', { status: 'shipped', carrier: 'USPS', tracking: 'track-1' })
    expect(transactions).toBe(allowed ? 1 : 0)
    if (!allowed) { expect(res.status).toBe(403); expect(res.json.error.code).toBe('SHOP_NOT_ACTIVE') }
  })
  test.each([['approved', 201], ['pending', 201], ['rejected', 403], ['suspended', 403]] as const)('payout onboarding as a %s shop returns %d', async (status, code) => {
    const res = await call(status, 'POST', '/api/seller/payouts/onboarding')
    expect(res.status).toBe(code)
    expect(touched('update payout_accounts')).toBe(code === 201)
  })
  test('a missing or unrecognized shop status is treated as not active', async () => {
    const res = await call('unknown', 'POST', '/api/seller/products', listing)
    expect(res.status).toBe(403); expect(res.json.error.code).toBe('SHOP_NOT_ACTIVE')
    expect(res.json.error.message).toContain('not active')
  })
})

describe('payout onboarding configuration (D1)', () => {
  test('missing Stripe configuration returns 503 and never activates payouts', async () => {
    Object.assign(config, { allowUnpaidTestOrders: false })
    const res = await call('approved', 'POST', '/api/seller/payouts/onboarding')
    expect(res.status).toBe(503); expect(res.json.error.code).toBe('PAYMENTS_NOT_CONFIGURED')
    expect(touched('update payout_accounts')).toBe(false); expect(stripe).not.toHaveBeenCalled()
  })
  test.each(['production', 'staging'])('%s cannot simulate onboarding even if the test flag leaks through', async (nodeEnv) => {
    Object.assign(config, { nodeEnv, allowUnpaidTestOrders: true })
    const res = await call('approved', 'POST', '/api/seller/payouts/onboarding')
    expect(res.status).toBe(503); expect(touched('update payout_accounts')).toBe(false)
  })
  test.each([['secret key only', { stripeSecretKey: 'sk_test_fixture' }], ['webhook secret only', { stripeWebhookSecret: 'whsec_fixture' }]] as const)('partial Stripe configuration (%s) is refused before any provider call', async (_label, keys) => {
    Object.assign(config, keys)
    const res = await call('approved', 'POST', '/api/seller/payouts/onboarding')
    expect(res.status).toBe(503); expect(res.json.error.code).toBe('PAYMENTS_NOT_CONFIGURED')
    expect(stripe).not.toHaveBeenCalled(); expect(touched('update payout_accounts')).toBe(false)
  })
  test('real onboarding waits for payment safety activation, like checkout and webhooks', async () => {
    Object.assign(config, { allowUnpaidTestOrders: false, stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture', paymentSafetyEnabled: false })
    const res = await call('approved', 'POST', '/api/seller/payouts/onboarding')
    expect(res.status).toBe(503); expect(res.json.error.code).toBe('PAYMENT_SAFETY_DISABLED'); expect(stripe).not.toHaveBeenCalled()
  })
  test('explicit local test mode keeps the existing simulated response', async () => {
    const res = await call('approved', 'POST', '/api/seller/payouts/onboarding')
    expect(res).toEqual({ status: 201, json: { data: { url: null } } })
    expect(queries.find(q => q.text.startsWith('update payout_accounts'))?.values).toEqual(['shop-approved'])
    expect(audit).toHaveBeenCalledWith('approved@example.test', 'Payout account marked active (local test mode, no Stripe)')
  })
  test('complete Stripe configuration keeps the existing onboarding link response', async () => {
    Object.assign(config, { allowUnpaidTestOrders: false, stripeSecretKey: 'sk_test_fixture', stripeWebhookSecret: 'whsec_fixture', paymentSafetyEnabled: true })
    const res = await call('approved', 'POST', '/api/seller/payouts/onboarding')
    expect(res).toEqual({ status: 201, json: { data: { url: 'https://connect.stripe.test/onboarding' } } })
    expect(stripe.mock.calls.map(c => c[0])).toEqual(['/accounts', '/account_links'])
  })
})

describe('remaining shop-status restrictions (D5)', () => {
  const writes = () => queries.filter(q => /^(update|insert|delete) |from submit_verification\(/.test(q.text))
  const actions: [string, string, string, unknown][] = [
    ['booth profile', 'PUT', '/api/seller/shop', { tagline: 'New tagline' }],
    ['shipping settings', 'PUT', '/api/seller/shipping', { flatRateCents: 500, freeOverCents: null, pickup: false, processingDays: [1, 3] }],
    ['verification', 'PUT', '/api/seller/verification', { businessType: 'individual', legalName: 'Test Maker', phone: '555-010-0100', addressLine1: '1 Test St', city: 'Richmond', state: 'VA', zip: '23219', agreement: true }],
    ['review reply', 'POST', '/api/seller/reviews/review-a/reply', { body: 'Thank you!' }],
  ]
  test.each(['approved', 'pending'])('a %s shop can still manage its booth, verification and replies', async (status) => {
    for (const [label, method, path, body] of actions) expect((await call(status, method, path, body)).status, label).toBe(method === 'POST' ? 201 : 200)
    expect((await call(status, 'POST', `/api/messages/threads/thread-${status}`, { body: 'Thanks for asking' })).status).toBe(201)
  })
  test.each(['rejected', 'suspended'])('a %s shop is read-only for booth, verification and replies', async (status) => {
    for (const [label, method, path, body] of actions) {
      const res = await call(status, method, path, body)
      expect(res.status, label).toBe(403); expect(res.json.error.code, label).toBe('SHOP_NOT_ACTIVE')
    }
    const reply = await call(status, 'POST', `/api/messages/threads/thread-${status}`, { body: 'Thanks for asking' })
    expect(reply.status).toBe(403); expect(reply.json.error.code).toBe('SHOP_NOT_ACTIVE')
    expect(writes()).toEqual([])
    for (const path of ['/api/seller/shipping', '/api/seller/verification', '/api/seller/reviews']) expect((await call(status, 'GET', path)).status, path).toBe(200)
  })
})

describe('listing stock integrity (D7)', () => {
  const row = (extra: Record<string, unknown> = {}) => ({ id: 'product-a', slug: 'mug', shop_id: 'shop-approved', title: 'Hand-thrown mug', category: 'ceramics', status: 'published',
    price_cents: 2500, stock: 5, variants: null, images: ['https://img.example.test/mug.jpg'], tags: ['handmade'], updated_at: new Date('2026-11-03T10:00:00.123Z'), ...extra })
  const sellOne = (p: any) => { p.stock -= 1; p.updated_at = new Date(p.updated_at.getTime() + 60_000) } // what checkout's adjustStock does
  const load = async () => (await call('approved', 'GET', '/api/seller/products/product-a')).json.data
  const save = (body: Record<string, unknown>) => call('approved', 'PUT', '/api/seller/products/product-a', { ...listing, ...body })
  beforeEach(() => { products.set('product-a', row()) })

  test('a save based on a stale version cannot restore stock that has since sold', async () => {
    const loaded = await load(); sellOne(products.get('product-a'))
    const res = await save({ stock: 5, updatedAt: loaded.updatedAt })
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('PRODUCT_CHANGED')
    expect(products.get('product-a').stock).toBe(4)
  })
  test('a save based on the current version applies the seller’s stock change', async () => {
    const loaded = await load()
    const res = await save({ stock: 9, updatedAt: loaded.updatedAt })
    expect(res.status).toBe(200); expect(res.json.data.stock).toBe(9); expect(products.get('product-a').stock).toBe(9)
    expect(res.json.data.updatedAt).not.toBe(loaded.updatedAt)
    expect((await save({ stock: 3, updatedAt: loaded.updatedAt })).status).toBe(409) // the first save moved the version on
  })
  test('per-option (variant) stock is protected the same way', async () => {
    products.set('product-a', row({ stock: null, variants: { name: 'Glaze', options: [{ label: 'Blue', stock: 2 }] } }))
    const loaded = await load(); const p = products.get('product-a')
    p.variants.options[0].stock = 1; p.updated_at = new Date(p.updated_at.getTime() + 60_000)
    const res = await save({ stock: undefined, variants: { name: 'Glaze', options: [{ label: 'Blue', stock: 2 }] }, updatedAt: loaded.updatedAt })
    expect(res.status).toBe(409); expect(products.get('product-a').variants.options[0].stock).toBe(1)
  })
  const versionError = { field: 'updatedAt', message: 'Reload the listing, then save again. Updates must include the listing’s updatedAt.' }
  test('an update without updatedAt is rejected and writes nothing', async () => {
    await load(); sellOne(products.get('product-a'))
    const res = await save({ stock: 5 })
    expect(res.status).toBe(422); expect(res.json.error.code).toBe('VALIDATION_ERROR'); expect(res.json.error.details).toContainEqual(versionError)
    expect(products.get('product-a').stock).toBe(4); expect(queries.some(q => q.text.startsWith('update products'))).toBe(false)
  })
  test.each([['free text', 'yesterday-ish'], ['a date only', '2026-11-03'], ['seconds precision', '2026-11-03T10:00:00Z'], ['a number', 1793700000123], ['null', null], ['an object', { at: 'x' }]])(
    'an updatedAt given as %s is rejected', async (_label, updatedAt) => {
      const res = await save({ stock: 5, updatedAt })
      expect(res.status).toBe(422); expect(res.json.error.details).toContainEqual(versionError)
      expect(queries.some(q => q.text.startsWith('update products'))).toBe(false)
    })
  test('concurrent saves from the same loaded version: one applies, the other gets 409', async () => {
    const loaded = await load()
    const [a, b] = await Promise.all([save({ stock: 7, updatedAt: loaded.updatedAt }), save({ stock: 2, updatedAt: loaded.updatedAt })])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(products.get('product-a').stock).toBe(a.status === 200 ? 7 : 2)
  })
  test('every update compares the version inside the UPDATE itself', async () => {
    const loaded = await load()
    expect((await save({ stock: 6, updatedAt: loaded.updatedAt })).status).toBe(200)
    const update = queries.find(q => q.text.startsWith('update products'))!
    expect(update.text).toContain("and date_trunc('milliseconds', updated_at) = ?")
    expect(update.values.at(-1)).toEqual(new Date(loaded.updatedAt))
  })
  test('a listing removed by VoxBazaar mid-edit stays removed', async () => {
    const loaded = await load(); removeDuringSave = true
    const res = await save({ stock: 5, updatedAt: loaded.updatedAt })
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('REMOVED'); expect(products.get('product-a').status).toBe('removed')
  })
  test('a listing already removed keeps its moderation error before any version check', async () => {
    products.get('product-a').status = 'removed'
    const res = await save({ stock: 5 })
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('REMOVED')
  })
  test('creating a listing needs no updatedAt', async () => {
    const res = await call('approved', 'POST', '/api/seller/products', listing)
    expect(res.status).toBe(201); expect(queries.some(q => q.text.startsWith('insert into products'))).toBe(true)
  })
})

describe('media uploads check the real file content (audit item 5)', () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]
  const WEBP = [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBPVP8 ')], MP4 = [0, 0, 0, 24, ...Buffer.from('ftypisom'), 0, 0, 2, 0]
  const WEBM = [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, ...Buffer.from('webm')]
  const bytes = (head: number[] | string, size = 64) => { const b = new Uint8Array(Math.max(size, head.length)); b.set(typeof head === 'string' ? Buffer.from(head) : head); return b }
  async function upload(content: Uint8Array, name: string, type: string, status = 'approved') {
    const form = new FormData(); form.append('file', new File([content as BlobPart], name, { type }))
    const res = await handle(new Request('http://api.test/api/media', { method: 'POST', headers: { authorization: `Bearer ${await signAccess(`seller-${status}`, 'fixture-session')}` }, body: form }))
    return { status: res.status, json: await res.json() as any }
  }
  test.each([['PNG', PNG, 'image/png', 'png'], ['JPEG', JPEG, 'image/jpeg', 'jpg'], ['WebP', WEBP, 'image/webp', 'webp'], ['MP4', MP4, 'video/mp4', 'mp4'], ['WebM', WEBM, 'video/webm', 'webm']] as const)('%s content is stored with its real type', async (_n, head, type, ext) => {
    const res = await upload(bytes(head as unknown as number[]), 'photo.bin', type)
    expect(res.status).toBe(201)
    const [file, key] = storeFile.mock.calls[0]!
    expect(file.type).toBe(type); expect(key).toEndWith(`.${ext}`); expect(res.json.data.url).toEndWith(`.${ext}`)
  })
  test('the stored extension comes from the content, never from the file name', async () => {
    const res = await upload(bytes(JPEG), 'invoice.html', '')
    expect(res.status).toBe(201); expect(storeFile.mock.calls[0]![1]).toEndWith('.jpg')
  })
  test.each([
    ['HTML declared as a PNG image', '<!doctype html><script>alert(1)</script>', 'evil.png', 'image/png'],
    ['SVG declared as SVG', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'logo.svg', 'image/svg+xml'],
    ['SVG renamed to .jpg and declared JPEG', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'photo.jpg', 'image/jpeg'],
    ['plain text declared as MP4', 'hello world, not a video', 'clip.mp4', 'video/mp4'],
    ['empty file', '', 'empty.png', 'image/png'],
  ])('%s is refused with 422 on field file', async (_n, content, name, type) => {
    const res = await upload(bytes(content, content ? 64 : 0), name, type)
    expect(res.status).toBe(422); expect(res.json.error.details).toEqual([expect.objectContaining({ field: 'file' })]); expect(storeFile).not.toHaveBeenCalled()
  })
  test('a declared type is ignored: PNG content sent as image/jpeg is stored as PNG', async () => {
    const res = await upload(bytes(PNG), 'photo.jpg', 'image/jpeg')
    expect(res.status).toBe(201)
    const [file, key] = storeFile.mock.calls[0]!
    expect(file.type).toBe('image/png'); expect(key).toEndWith('.png')
  })
  test('size limits stay: an image over 10 MB is refused', async () => {
    const res = await upload(bytes(PNG, 10 * 1024 * 1024 + 1), 'big.png', 'image/png')
    expect(res.status).toBe(422); expect(storeFile).not.toHaveBeenCalled()
  })
})

describe('listing media must be our uploads or on the allowlist (audit item 5)', () => {
  const OWN = 'https://api.example.test/uploads/shop-approved_m_fixture.jpg'
  const create = (body: Record<string, unknown>) => call('approved', 'POST', '/api/seller/products', { ...listing, ...body })
  test.each([[[OWN]], [['https://img.example.test/mug.jpg']], [[OWN, 'https://img.example.test/b.webp']]])('%p is accepted', async (images) => {
    expect((await create({ images })).status).toBe(201)
  })
  test.each([
    [['https://evil.example/x.jpg']], [['javascript:alert(1)']], [['data:image/svg+xml;base64,PHN2Zz4=']], [['http://img.example.test/mug.jpg']],
    [['https://api.example.test/other/x.jpg']], [['https://api.example.test/uploads/x.jpg?redirect=https://evil.example']], [[OWN, 'https://evil.example/x.jpg']],
  ])('%p is refused with 422 on field images', async (images) => {
    const res = await create({ images })
    expect(res.status).toBe(422); expect(res.json.error.details).toContainEqual(expect.objectContaining({ field: 'images' }))
    expect(queries.some(q => q.text.startsWith('insert into products'))).toBe(false)
  })
  test('a video link to another site is refused on field videoUrl; our own upload is accepted', async () => {
    const bad = await create({ videoUrl: 'https://evil.example/clip.mp4' })
    expect(bad.status).toBe(422); expect(bad.json.error.details).toContainEqual(expect.objectContaining({ field: 'videoUrl' }))
    expect((await create({ videoUrl: 'https://api.example.test/uploads/shop-approved_m_fixture.mp4' })).status).toBe(201)
  })
  test('an existing listing keeps the photo links it already has, but cannot add new outside links', async () => {
    const legacy = 'https://lh3.googleusercontent.com/seed-photo'
    products.set('product-a', { id: 'product-a', slug: 'mug', shop_id: 'shop-approved', title: 'Hand-thrown mug', category: 'ceramics', status: 'published', price_cents: 2500, stock: 5,
      variants: null, images: [legacy], video_url: '', tags: ['handmade'], updated_at: new Date('2026-11-03T10:00:00.123Z') })
    const keep = await call('approved', 'PUT', '/api/seller/products/product-a', { ...listing, images: [legacy], updatedAt: '2026-11-03T10:00:00.123Z' })
    expect(keep.status).toBe(200)
    const add = await call('approved', 'PUT', '/api/seller/products/product-a', { ...listing, images: [legacy, 'https://lh3.googleusercontent.com/new'], updatedAt: '2026-11-03T10:00:01.123Z' })
    expect(add.status).toBe(422); expect(add.json.error.details).toContainEqual(expect.objectContaining({ field: 'images' }))
  })
})

describe('payout status after Stripe onboarding (Accounts v2)', () => {
  const read = async (fresh: string | null) => {
    refreshConnectStatus.mockClear(); refreshConnectStatus.mockImplementation(async () => fresh)
    try { return await call('approved', 'GET', '/api/seller/payouts') } finally { payoutRow = { status: 'not_connected', stripe_account_id: null } }
  }
  test('a seller back from Stripe sees the status Stripe reports now', async () => {
    payoutRow = { status: 'onboarding', stripe_account_id: 'acct_mocked_test' }
    const res = await read('active')
    expect(res.status).toBe(200); expect(res.json.data.status).toBe('active')
    expect(refreshConnectStatus).toHaveBeenCalledTimes(1); expect((refreshConnectStatus.mock.calls[0] as unknown[])[0]).toBe('shop-approved')
  })
  test('an unanswered refresh keeps the stored status', async () => {
    payoutRow = { status: 'onboarding', stripe_account_id: 'acct_mocked_test' }
    const res = await read(null)
    expect(res.status).toBe(200); expect(res.json.data.status).toBe('onboarding')
  })
  test.each([['not_connected', null], ['active', 'acct_mocked_test'], ['onboarding', null]] as const)('a %s account (%s) is not read from Stripe', async (status, account) => {
    payoutRow = { status, stripe_account_id: account }
    const res = await read('active')
    expect(res.status).toBe(200); expect(res.json.data.status).toBe(status); expect(refreshConnectStatus).not.toHaveBeenCalled()
  })
})
