import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'

// Imported only in the child process. All data below is synthetic and in memory.
const users = new Map<string, any>()
const orders = new Map<string, any>()
const threads = new Map<string, any>()
const reviews: any[] = []
const queries: { text: string; values: any[] }[] = []
const shop = { id: 'shop-a', name: 'Maker A', owner_email: 'maker@example.test', status: 'approved' }
const product = { id: 'product-a', shop_id: shop.id, title: 'Handmade mug', status: 'published' }
const copy = <T>(value: T): T => structuredClone(value)

// This is a fixture query dispatcher, not a database connection. Unknown SQL fails.
const sql: any = (strings: TemplateStringsArray, ...values: any[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  queries.push({ text, values })
  let result: any[]
  if (text.startsWith('select auth_session_active(')) { result = [{ active: values[1] === 'fixture-session' && users.has(values[0]) && users.get(values[0]).status === 'active' }] }
  else if (text.startsWith('select * from users where id =')) {
    result = users.has(values[0]) ? [users.get(values[0])] : []
  } else if (text.startsWith('select * from orders where id =')) {
    result = orders.has(values[0]) ? [orders.get(values[0])] : []
  } else if (text.startsWith('select vo.*, json_build_object')) {
    result = orders.has(values[0]) ? [vendorOrder(values[0])] : []
  } else if (text.startsWith('select * from refunds') || text.startsWith('select vendor_order_id, product_id from reviews')) {
    result = []
  } else if (text.startsWith("select to_regclass('shipments')")) {
    result = [{ labels: false }]
  } else if (text.startsWith('select id from orders where buyer_id =')) {
    result = [...orders.values()].filter(o => o.buyer_id === values[0] || (text.includes('or email =') && o.email === values[1])).map(o => ({ id: o.id }))
  } else if (text.startsWith('select id from orders')) {
    result = [...orders.values()].map(o => ({ id: o.id }))
  } else if (text.startsWith('select vo.*, o.buyer_id')) {
    const o = [...orders.values()].find(o => o.id + '-1' === values[0])
    result = o ? [{ ...vendorOrder(o.id), buyer_id: o.buyer_id, email: o.email, access_key: o.access_key, contact: o.contact }] : []
  } else if (text.startsWith('insert into reviews')) {
    const [id, product_id, shop_id, vendor_order_id, user_id, author_name, rating, body] = values
    const row = { id, product_id, shop_id, vendor_order_id, user_id, author_name, rating, body, reply: null, created_at: '2026-11-02T00:00:00Z' }
    reviews.push(row); result = [row]
  } else if (text.startsWith('select s.id, s.name, u.email as owner_email')) {
    result = values[0] === shop.id ? [shop] : []
  } else if (text.startsWith('select id, title from products')) {
    result = values[0] === product.id && (values.length === 1 || values[1] === product.shop_id) &&
      (!text.includes("status = 'published'") || product.status === 'published') ? [product] : []
  } else if (text.startsWith('select * from threads where shop_id =')) {
    const [shopId, identity, productId] = values
    result = [...threads.values()].filter(t => t.shop_id === shopId && t.product_id === productId &&
      (text.includes("messages->0->>'buyerUserId'") ? t.messages[0]?.buyerUserId === identity : t.buyer_email === identity))
  } else if (text.startsWith('insert into threads')) {
    const [id, shop_id, buyer_email, buyer_name, product_id, product_title, messages] = values
    const row = { id, shop_id, buyer_email, buyer_name, product_id, product_title, messages: copy(messages), updated_at: '2026-11-02T00:00:00Z' }
    threads.set(id, row); result = [row]
  } else if (text.startsWith('update threads set messages =')) {
    const row = threads.get(values[1])
    if (!row) throw new Error('Unknown thread')
    row.messages.push(...copy(values[0])); result = [row]
  } else if (text.startsWith('select t.*, s.name as shop_name, ou.email')) {
    const row = threads.get(values[0])
    result = row ? [{ ...row, shop_name: shop.name, owner_email: shop.owner_email, shop_status: shop.status }] : []
  } else if (text.startsWith('select t.*, s.name as shop_name')) {
    result = [...threads.values()].filter(t => text.includes('t.shop_id =') ? t.shop_id === values[0] :
      text.includes("messages->0->>'buyerUserId'") ? t.messages[0]?.buyerUserId === values[0] : t.buyer_email === values[0])
      .map(t => ({ ...t, shop_name: shop.name }))
  } else if (text.startsWith('select u.*, s.name as shop_name')) {
    result = [...users.values()].map(u => ({ ...u, shop_name: null, order_count: [...orders.values()].filter(o =>
      o.buyer_id === u.id || (text.includes('or o.email = u.email') && o.email === u.email)).length }))
  } else if (text.startsWith('select count(*)::int as orders')) {
    result = [{ orders: orders.size, gmv: 10000 }]
  } else if (text.startsWith('select vo.items, vo.subtotal_cents')) {
    result = [] // sales insights rows (lib/analytics.ts); aggregate only
  } else if (text.includes('as fees from vendor_orders')) {
    result = [{ fees: 500 }]
  } else if (text.includes('as sellers, count(*)')) {
    result = [{ sellers: 1, pending: 0 }]
  } else if (text.startsWith('select count(*)::int as n from products') || text.startsWith('select count(*)::int as n from reports')) {
    result = [{ n: 1 }]
  } else if (text.startsWith('select count(*)::int as n from users')) {
    result = [{ n: users.size }]
  } else {
    throw new Error(`Unexpected fixture SQL: ${text}`)
  }
  return Promise.resolve(copy(result))
}
sql.begin = sql.unsafe = () => { throw new Error('Transactions and raw SQL are forbidden in P0 unit tests') }
const sendMail = mock(async () => {})
const forbiddenExternal = mock(async () => { throw new Error('External operations are forbidden in P0 unit tests') })
mock.module('../src/lib/env', () => ({ env: {
  jwtSecret: 'security-p0-unit-tests-only', accessTtlSec: 900, refreshTtlSec: 3600,
  corsOrigins: ['http://test'], webUrl: 'http://test', nodeEnv: 'test', cookieSameSite: 'Lax', cookieSecure: false,
} }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_${crypto.randomUUID()}`, audit: mock(async () => {}),
  getSettings: forbiddenExternal, DEFAULT_SETTINGS: {}, textArray: (v: string[]) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/services', () => ({
  sendMail, mailLayout: (_title: string, body: string) => body,
  stripe: forbiddenExternal, stripeEnabled: () => false, storeFile: forbiddenExternal,
  verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')
const { signAccess } = await import('../src/lib/auth')

function vendorOrder(orderId: string) {
  return { id: orderId + '-1', order_id: orderId, shop_id: shop.id, shop_json: { id: shop.id, name: shop.name },
    items: [{ productId: product.id, title: product.title, quantity: 1 }], status: 'delivered',
    delivery: 'ship', processing_days: [1, 2], subtotal_cents: 1000, shipping_cents: 100, tax_cents: 60,
    platform_fee_cents: 50, payout_cents: 1050, history: [], carrier: 'USPS', tracking: 'tracking', created_at: '2026-11-02T00:00:00Z' }
}
function makeUser(id: string, email: string, role = 'buyer', staffRole: string | null = null, shopId: string | null = null) {
  return { id, email, role, staff_role: staffRole, shop_id: shopId, full_name: 'Test Buyer', status: 'active' }
}
function seedFixtures() {
  users.clear(); orders.clear(); threads.clear(); reviews.length = 0; queries.length = 0
  users.set('buyer-a', makeUser('buyer-a', 'buyer@example.test'))
  users.set('buyer-b', makeUser('buyer-b', 'other@example.test'))
  users.set('email-claimant', makeUser('email-claimant', 'guest@example.test'))
  users.set('same-email', makeUser('same-email', 'buyer@example.test'))
  users.set('seller-a', makeUser('seller-a', 'maker@example.test', 'seller', null, shop.id))
  users.set('seller-b', makeUser('seller-b', 'other-maker@example.test', 'seller', null, 'shop-b'))
  for (const role of ['super_admin', 'support', 'moderator']) users.set(role, makeUser(role, role + '@example.test', 'admin', role))
  users.set('no-staff-role', makeUser('no-staff-role', 'staff@example.test', 'admin'))
  for (const [id, buyerId, email] of [['guest-order', null, 'guest@example.test'], ['buyer-order', 'buyer-a', 'buyer@example.test'], ['other-order', 'buyer-b', 'other@example.test']]) {
    orders.set(id!, { id, buyer_id: buyerId, email, access_key: 'key-' + id, contact: { fullName: 'Private Buyer', phone: '555-0100' },
      address: { line1: 'Private street address' }, payment: { status: 'paid' }, items_cents: 1000, shipping_cents: 100, tax_cents: 60, total_cents: 1160, created_at: '2026-11-02T00:00:00Z' })
  }
  for (const [id, email, owner] of [['legacy-thread', 'guest@example.test', null], ['owned-thread', 'buyer@example.test', 'buyer-a'], ['other-thread', 'other@example.test', 'buyer-b']]) {
    threads.set(id!, { id, shop_id: shop.id, buyer_email: email, buyer_name: 'Private Buyer', product_id: product.id, product_title: product.title,
      messages: [{ from: 'buyer', body: 'Private buyer history', at: '2026-11-02T00:00:00Z', ...(owner ? { buyerUserId: owner } : {}) }], updated_at: '2026-11-02T00:00:00Z' })
  }
  product.shop_id = shop.id; product.status = 'published'
  sendMail.mockClear(); forbiddenExternal.mockClear()
}
beforeEach(seedFixtures)
afterEach(() => { expect(forbiddenExternal).not.toHaveBeenCalled() })
async function call(method: string, path: string, userId?: string, body?: unknown) {
  const headers: Record<string, string> = {}
  if (userId) headers.Authorization = 'Bearer ' + await signAccess(userId, 'fixture-session')
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await handle(new Request('http://test' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }))
  return { status: res.status, payload: await res.json() as any }
}
function expectForbidden(result: { status: number; payload: any }, status = 403) {
  expect(result.status).toBe(status)
  expect(result.payload.data).toBeUndefined()
  expect(result.payload.error.code).toBe(status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN')
}
function expectPublicThread(thread: any) {
  expect(Object.keys(thread).sort()).toEqual(['id', 'shopId', 'shopName', 'buyerEmail', 'buyerName', 'productId', 'productTitle', 'messages', 'updatedAt'].sort())
  for (const msg of thread.messages) expect(Object.keys(msg).sort()).toEqual(['from', 'body', 'at'].sort())
}

describe('order ownership and purchase reviews', () => {
  test('anonymous order access requires the correct existing guest key', async () => {
    expectForbidden(await call('GET', '/api/orders/guest-order'))
    expectForbidden(await call('GET', '/api/orders/guest-order?key=wrong'))
    const good = await call('GET', '/api/orders/guest-order?key=key-guest-order')
    expect(good.status).toBe(200); expect(good.payload.data.id).toBe('guest-order')
    expect(good.payload.data._accessKey).toBeUndefined()
  })
  test('order responses never include an in-flight refund record (staff actor, reason or idempotency key)', async () => {
    orders.get('buyer-order').payment = { status: 'paid', refundReconciliationRequired: true,
      pendingRefund: { key: 'vb-refund-test-internal-key', actor: 'support@example.test', reason: 'Internal note', vendorOrderId: 'buyer-order-1', amountCents: 100 } }
    for (const [path, user] of [['/api/orders/buyer-order', 'buyer-a'], ['/api/admin/orders', 'super_admin']] as const) {
      const res = await call('GET', path, user)
      expect(res.status, path).toBe(200)
      const text = JSON.stringify(res.payload)
      for (const secret of ['pendingRefund', 'vb-refund-test-internal-key', 'support@example.test', 'Internal note']) expect(text, path).not.toContain(secret)
      expect(text, path).toContain('refundReconciliationRequired')
    }
  })
  test.each(['guest-order', 'buyer-order'])('an email match cannot read %s', async id => {
    expectForbidden(await call('GET', '/api/orders/' + id, id === 'guest-order' ? 'email-claimant' : 'same-email'))
  })
  test('account order lists use buyer ID only', async () => {
    for (const id of ['email-claimant', 'same-email']) {
      const r = await call('GET', '/api/orders', id)
      expect(r.status).toBe(200); expect(r.payload.data).toEqual([])
    }
    expect((await call('GET', '/api/orders', 'buyer-a')).payload.data.map((o: any) => o.id)).toEqual(['buyer-order'])
  })
  test('the original buyer retains access even when contact email differs', async () => {
    orders.get('buyer-order').email = 'different@example.test'
    const r = await call('GET', '/api/orders/buyer-order', 'buyer-a')
    expect(r.status).toBe(200); expect(r.payload.data.vendorOrders[0].items[0].productId).toBe(product.id)
  })
  test('another buyer or seller cannot read a customer order', async () => {
    for (const id of ['buyer-b', 'seller-a', 'seller-b']) expectForbidden(await call('GET', '/api/orders/buyer-order', id))
  })
  test('authenticated guest-key holders retain capability-based access', async () => {
    expect((await call('GET', '/api/orders/guest-order?key=key-guest-order', 'email-claimant')).status).toBe(200)
  })
  test('unauthenticated order listing is rejected', async () => { expectForbidden(await call('GET', '/api/orders'), 401) })
  test.each(['guest-order', 'buyer-order'])('an email match cannot review %s', async id => {
    expectForbidden(await call('POST', '/api/reviews', id === 'guest-order' ? 'email-claimant' : 'same-email', { vendorOrderId: id + '-1', productId: product.id, rating: 5 }))
    expect(reviews).toHaveLength(0)
  })
  test('buyers and guest-key holders retain purchase-review access', async () => {
    for (const [id, userId, key] of [['buyer-order', 'buyer-a', undefined], ['guest-order', undefined, 'key-guest-order']]) {
      const r = await call('POST', '/api/reviews', userId, { vendorOrderId: id + '-1', productId: product.id, rating: 5, body: 'Lovely', key })
      expect(r.status).toBe(201); expect(r.payload.data.rating).toBe(5)
    }
  })
})

describe('message privacy and tenant isolation', () => {
  const message = { shopId: shop.id, productId: product.id, email: 'guest@example.test', body: 'A new question' }
  test('guest submission cannot retrieve or append to an email-matched thread', async () => {
    const r = await call('POST', '/api/messages', undefined, message)
    expect(r.status).toBe(201); expect(r.payload.data.id).not.toBe('legacy-thread')
    expect(r.payload.data.messages.map((m: any) => m.body)).toEqual([message.body])
    expect(threads.get('legacy-thread').messages).toHaveLength(1); expectPublicThread(r.payload.data)
  })
  test('repeated guest submissions cannot discover earlier guest history', async () => {
    const first = await call('POST', '/api/messages', undefined, message)
    const second = await call('POST', '/api/messages', undefined, { ...message, body: 'Second question' })
    expect(second.payload.data.id).not.toBe(first.payload.data.id)
    expect(second.payload.data.messages.map((m: any) => m.body)).toEqual(['Second question'])
  })
  test('an email claimant cannot adopt legacy conversation history', async () => {
    const r = await call('POST', '/api/messages', 'email-claimant', message)
    expect(r.status).toBe(201); expect(r.payload.data.id).not.toBe('legacy-thread')
    expect(r.payload.data.messages).toHaveLength(1); expect(threads.get('legacy-thread').messages).toHaveLength(1)
  })
  test('anonymous callers cannot retrieve account-bound history or inject ownership', async () => {
    const r = await call('POST', '/api/messages', undefined, { ...message, email: 'buyer@example.test', buyerUserId: 'buyer-a' })
    expect(r.status).toBe(201); expect(r.payload.data.id).not.toBe('owned-thread')
    expect(r.payload.data.messages).toHaveLength(1); expect(threads.get('owned-thread').messages).toHaveLength(1)
    expect(threads.get(r.payload.data.id).messages[0].buyerUserId).toBeUndefined()
  })
  test('a different account with the same email cannot reuse a bound thread', async () => {
    const r = await call('POST', '/api/messages', 'same-email', message)
    expect(r.status).toBe(201); expect(r.payload.data.id).not.toBe('owned-thread')
    expect(threads.get('owned-thread').messages).toHaveLength(1)
    expect(threads.get(r.payload.data.id).messages[0].buyerUserId).toBe('same-email')
  })
  test.each(['different-shop', 'draft', 'missing'])('product-linked messages reject %s products', async state => {
    if (state === 'different-shop') product.shop_id = 'shop-b'
    if (state === 'draft') product.status = 'draft'
    const r = await call('POST', '/api/messages', 'buyer-a', { ...message, productId: state === 'missing' ? 'missing-product' : product.id })
    expect(r.status).toBe(404); expect(r.payload.error.code).toBe('NOT_FOUND')
    expect(r.payload.data).toBeUndefined(); expect(sendMail).not.toHaveBeenCalled(); expect(threads.size).toBe(3)
  })
  test('general shop questions still work without a product ID', async () => {
    const { productId, ...general } = message
    const r = await call('POST', '/api/messages', 'buyer-a', general)
    expect(r.status).toBe(201); expect(r.payload.data.productId).toBeNull(); expectPublicThread(r.payload.data)
  })
  test('signed-in conversations are reused only for their authenticated buyer ID', async () => {
    const r = await call('POST', '/api/messages', 'buyer-a', { ...message, buyerUserId: 'buyer-b' })
    expect(r.status).toBe(201); expect(r.payload.data.id).toBe('owned-thread')
    expect(r.payload.data.messages).toHaveLength(2); expectPublicThread(r.payload.data)
    expect(threads.get('owned-thread').messages[0].buyerUserId).toBe('buyer-a')
  })
  test('new conversations persist server-owned identity and omit it from every DTO', async () => {
    const first = await call('POST', '/api/messages', 'email-claimant', { ...message, buyerUserId: 'buyer-a' })
    expect(threads.get(first.payload.data.id).messages[0].buyerUserId).toBe('email-claimant'); expectPublicThread(first.payload.data)
    const second = await call('POST', '/api/messages', 'email-claimant', message)
    expect(second.payload.data.id).toBe(first.payload.data.id); expect(second.payload.data.messages).toHaveLength(2)
  })
  test('matching email cannot list or reply to another account or legacy conversation', async () => {
    for (const [userId, threadId] of [['email-claimant', 'legacy-thread'], ['same-email', 'owned-thread']]) {
      const list = await call('GET', '/api/messages/threads', userId)
      expect(list.status).toBe(200); expect(list.payload.data).toEqual([])
      expectForbidden(await call('POST', '/api/messages/threads/' + threadId, userId, { body: 'Impersonation' }))
      expect(threads.get(threadId).messages).toHaveLength(1)
    }
    expect(sendMail).not.toHaveBeenCalled()
  })
  test('conversation owners retain list/reply access and message DTO shape', async () => {
    const list = await call('GET', '/api/messages/threads', 'buyer-a')
    expect(list.payload.data.map((t: any) => t.id)).toEqual(['owned-thread']); expectPublicThread(list.payload.data[0])
    const reply = await call('POST', '/api/messages/threads/owned-thread', 'buyer-a', { body: 'Thanks' })
    expect(reply.status).toBe(201); expect(reply.payload.data.messages).toHaveLength(2); expectPublicThread(reply.payload.data)
  })
  test('seller list/reply access stays scoped to its shop, including legacy guests', async () => {
    const list = await call('GET', '/api/messages/threads', 'seller-a')
    expect(list.payload.data.map((t: any) => t.id)).toContain('legacy-thread')
    for (const t of list.payload.data) expectPublicThread(t)
    expect((await call('POST', '/api/messages/threads/legacy-thread', 'seller-a', { body: 'Seller response' })).status).toBe(201)
    expect((await call('GET', '/api/messages/threads', 'seller-b')).payload.data).toEqual([])
    expectForbidden(await call('POST', '/api/messages/threads/owned-thread', 'seller-b', { body: 'Wrong shop' }))
  })
  test('knowing a thread ID grants no access to another buyer or staff member', async () => {
    for (const id of ['buyer-b', 'moderator', 'support', 'super_admin']) expectForbidden(await call('POST', '/api/messages/threads/owned-thread', id, { body: 'Not mine' }))
  })
  test('anonymous users cannot list or reply to conversations', async () => {
    expectForbidden(await call('GET', '/api/messages/threads'), 401)
    expectForbidden(await call('POST', '/api/messages/threads/owned-thread', undefined, { body: 'Not mine' }), 401)
  })
})

describe('staff order permissions', () => {
  test.each(['moderator', 'no-staff-role'])('%s cannot bypass orders:read through the customer endpoint', async role => {
    expectForbidden(await call('GET', '/api/orders/buyer-order', role)); expectForbidden(await call('GET', '/api/admin/orders', role))
  })
  test.each(['support', 'super_admin'])('%s retains permitted customer/admin order access', async role => {
    for (const path of ['/api/orders/buyer-order', '/api/admin/orders']) {
      const r = await call('GET', path, role); expect(r.status).toBe(200); expect(JSON.stringify(r.payload)).not.toContain('_accessKey')
    }
  })
  test('admin account counts never attribute guest purchases by email', async () => {
    const r = await call('GET', '/api/admin/users', 'support'); expect(r.status).toBe(200)
    const byId = new Map<string, any>(r.payload.data.map((u: any) => [u.id, u]))
    expect(byId.get('email-claimant').orderCount).toBe(0); expect(byId.get('same-email').orderCount).toBe(0); expect(byId.get('buyer-a').orderCount).toBe(1)
  })
  test('moderator stats retain the contract without reading private recent orders', async () => {
    const r = await call('GET', '/api/admin/stats', 'moderator')
    expect(r.status).toBe(200); expect(r.payload.data.orders).toBe(3); expect(r.payload.data.recentOrders).toEqual([])
    expect(JSON.stringify(r.payload)).not.toContain('Private street address')
    expect(queries.some(q => q.text.startsWith('select * from orders') || q.text.startsWith('select id from orders'))).toBe(false)
  })
  test.each(['support', 'super_admin'])('%s overview retains authorized recent order DTOs', async role => {
    const r = await call('GET', '/api/admin/stats', role)
    expect(r.status).toBe(200); expect(r.payload.data.recentOrders).toHaveLength(3)
    expect(r.payload.data.recentOrders[0].address.line1).toBe('Private street address'); expect(r.payload.data.recentOrders[0]._accessKey).toBeUndefined()
  })
  test.each([
    ['GET', '/api/admin/orders', 'buyer-a'], ['GET', '/api/admin/stats', 'buyer-a'],
    ['POST', '/api/admin/orders/buyer-order/refunds', 'moderator'], ['GET', '/api/admin/finance', 'support'],
    ['GET', '/api/admin/users', 'moderator'], ['POST', '/api/admin/staff', 'support'],
  ])('%s %s rejects unauthorized role %s before reading private records', async (method, path, role) => {
    expectForbidden(await call(method!, path!, role, method === 'POST' ? {} : undefined))
    expect(queries.every(q => q.text.startsWith('select * from users where id =') || q.text === 'select auth_session_active(?,?) as active')).toBe(true)
  })
})
