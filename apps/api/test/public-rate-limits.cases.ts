import { afterAll, beforeEach, describe, expect, mock, setSystemTime, test } from 'bun:test'

// Imported only in the child process. A fake database answers just enough for each route to succeed, so a request under
// the limit gets the route's normal answer and only the limiter can turn it into a 429. Time is controlled with
// setSystemTime, so window resets are tested without waiting.
const START = new Date('2026-11-25T12:00:00.000Z')
setSystemTime(START)
const config: any = { jwtSecret: crypto.randomUUID() + crypto.randomUUID(), accessTtlSec: 7 * 24 * 3600, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test', cookieSameSite: 'Lax', nodeEnv: 'test', trustedProxyHops: 0 }

const USERS: Record<string, any> = {
  usr_a: { id: 'usr_a', email: 'buyer.a@example.test', full_name: 'Buyer A', role: 'buyer', staff_role: null, shop_id: null, status: 'active' },
  usr_b: { id: 'usr_b', email: 'buyer.b@example.test', full_name: 'Buyer B', role: 'buyer', staff_role: null, shop_id: null, status: 'active' },
  usr_s: { id: 'usr_s', email: 'seller.s@example.test', full_name: 'Seller S', role: 'seller', staff_role: null, shop_id: 'shp_1', status: 'active' },
  usr_t: { id: 'usr_t', email: 'seller.t@example.test', full_name: 'Seller T', role: 'seller', staff_role: null, shop_id: 'shp_2', status: 'active' },
}
const thread = () => ({ id: 'thr_1', shop_id: 'shp_1', shop_name: 'Shop One', owner_email: 'owner@example.test', shop_status: 'approved', buyer_email: USERS.usr_a.email,
  buyer_name: 'Buyer A', product_id: null, product_title: null, messages: [{ from: 'buyer', body: 'Hello', at: START.toISOString(), buyerUserId: 'usr_a' }] })

const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
  if (!Array.isArray(strings) || !('raw' in (strings as any))) return { fragment: 'list' }
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  if (text.startsWith('select auth_session_active('))return Promise.resolve([{ active: true }])
  if (text.startsWith('select * from users where id =')) return Promise.resolve(USERS[String(values[0])] ? [USERS[String(values[0])]] : [])
  if (text.startsWith('select s.id, s.name, u.email as owner_email from shops s')) return Promise.resolve([{ id: 'shp_1', name: 'Shop One', owner_email: 'owner@example.test' }])
  if (text.startsWith('select * from threads where shop_id')) return Promise.resolve([])
  if (text.startsWith('insert into threads')) return Promise.resolve([thread()])
  if (text.startsWith('select t.*, s.name as shop_name, ou.email as owner_email')) return Promise.resolve([thread()])
  if (text.startsWith('update threads set messages')) return Promise.resolve([thread()])
  if (text.startsWith('select title as name from products')) return Promise.resolve([{ name: 'A mug' }])
  if (text.startsWith('insert into reports')) return Promise.resolve([])
  if (text.startsWith('select vo.*, o.buyer_id, o.email, o.access_key, o.contact from vendor_orders vo')) return Promise.resolve([{ id: 'vo_1', status: 'delivered', buyer_id: 'usr_a', access_key: 'key_fixture', items: [], contact: { fullName: 'Buyer A' } }])
  throw new Error(`Unexpected fixture SQL: ${text}`)
}
sql.begin = async () => { throw new Error('No transaction is expected in this suite') }
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }

const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in this suite') })
const storeFile = mock(async () => 'https://media.example.test/upload.png')
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_fixture`, audit: mock(async () => {}), getSettings: async () => ({ platformFeeRate: 0.05, fallbackTaxRates: {} }), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/connect-onboarding', () => ({ startConnectOnboarding: forbiddenExternal, refreshConnectStatus: forbiddenExternal }))
mock.module('../src/lib/services', () => ({
  stripe: forbiddenExternal, stripeEnabled: () => false, sendMail: mock(async () => {}), mailLayout: (_title: string, body: string) => body,
  storeFile, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')
const { signAccess } = await import('../src/lib/auth')
const { PUBLIC_LIMITS, resetPublicLimits } = await import('../src/lib/public-limits')

const tokens: Record<string, string> = {}
for (const id of Object.keys(USERS)) tokens[id] = await signAccess(id, 'ls_fixture_' + id)

const socket = (address: string) => ({ requestIP: () => ({ address }) })
let freshCount = 0
/** A new active account (with its own token) that no limiter has seen yet. */
const freshUser = async (role: 'buyer' | 'seller') => {
  const id = 'usr_fresh_' + ++freshCount
  USERS[id] = { id, email: id + '@example.test', full_name: id, role, staff_role: null, shop_id: role === 'seller' ? 'shp_' + id : null, status: 'active' }
  tokens[id] = await signAccess(id, 'ls_fixture_' + id)
  return id
}
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, ...new Array(48).fill(0)])
type Name = keyof typeof PUBLIC_LIMITS
const send = async (name: Name, { user = null as string | null, ip = '203.0.113.10' } = {}) => {
  const headers: Record<string, string> = user ? { authorization: `Bearer ${tokens[user]}` } : {}
  let path = '', body: BodyInit
  if (name === 'media') {
    path = '/api/media'
    const form = new FormData(); form.set('file', new File([PNG], 'photo.png', { type: 'image/png' })); body = form
  } else if (name === 'reviewPhoto') {
    path = '/api/reviews/photos'
    const form = new FormData(); form.set('file', new File([PNG], 'photo.png', { type: 'image/png' })); form.set('vendorOrderId', 'vo_1'); form.set('key', 'key_fixture'); body = form
  } else {
    headers['content-type'] = 'application/json'
    path = name === 'messageStart' ? '/api/messages' : name === 'messageReply' ? '/api/messages/threads/thr_1' : name === 'report' ? '/api/reports' : '/api/checkout/quote'
    body = JSON.stringify(name === 'messageStart' ? { shopId: 'shp_1', body: 'Is this mug dishwasher safe? SECRET-BODY', email: 'guest.person@example.test' }
      : name === 'messageReply' ? { body: 'Thanks! SECRET-BODY' }
      : name === 'report' ? { targetType: 'product', targetId: 'prd_1', reason: 'spam', details: 'SECRET-BODY', email: 'guest.person@example.test' }
      : { items: [] })
  }
  return handle(new Request('http://api.test' + path, { method: 'POST', headers, body }), socket(ip))
}
const okStatus = (name: Name) => (name === 'quote' ? 200 : 201)

const warnings: string[] = []
const originalWarn = console.warn
console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(' ')) }
afterAll(() => { console.warn = originalWarn; setSystemTime() })
beforeEach(() => { resetPublicLimits(); setSystemTime(START); warnings.length = 0 })

// Signed-in cases: each route needs a user allowed to use it.
const signedIn: Record<Name, string> = { messageStart: 'usr_a', messageReply: 'usr_a', report: 'usr_a', media: 'usr_s', reviewPhoto: 'usr_a', quote: 'usr_a' }

describe.each(Object.keys(PUBLIC_LIMITS) as Name[])('%s', (name) => {
  const cfg = PUBLIC_LIMITS[name]
  test(`signed in: ${cfg.perUser} requests pass, the next is 429 with Retry-After in the standard envelope`, async () => {
    for (let i = 0; i < cfg.perUser; i++) expect((await send(name, { user: signedIn[name] })).status).toBe(okStatus(name))
    const res = await send(name, { user: signedIn[name] })
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a few minutes and try again.' } })
    const retry = Number(res.headers.get('retry-after'))
    expect(Number.isInteger(retry)).toBe(true)
    expect(retry).toBeGreaterThan(0)
    expect(retry).toBeLessThanOrEqual(cfg.windowMs / 1000)
  })
  test('the limit resets after the window', async () => {
    for (let i = 0; i < cfg.perUser; i++) await send(name, { user: signedIn[name] })
    expect((await send(name, { user: signedIn[name] })).status).toBe(429)
    setSystemTime(new Date(START.getTime() + cfg.windowMs - 1000))
    expect((await send(name, { user: signedIn[name] })).status).toBe(429)
    setSystemTime(new Date(START.getTime() + cfg.windowMs + 1))
    expect((await send(name, { user: signedIn[name] })).status).toBe(okStatus(name))
  })
  test(`per address: ${cfg.perIp} requests pass from one address, the next is 429; another address is not blocked`, async () => {
    // Each request comes from a different signed-in user (fresh accounts), so only the address limit can apply.
    // messageReply: only the thread's buyer may reply, so other users get 403 after the limiter; that still counts.
    const role = name === 'media' ? 'seller' : 'buyer'
    for (let i = 0; i < cfg.perIp; i++) expect((await send(name, { user: await freshUser(role) })).status).not.toBe(429)
    const blocked = await send(name, { user: await freshUser(role) })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(warnings.at(-1)).toBe(JSON.stringify({ event: 'rate_limited', route: cfg.route, reason: 'ip_limit' }))
    expect((await send(name, { user: await freshUser(role), ip: '203.0.113.99' })).status).not.toBe(429)
  })
})

describe('isolation and logging', () => {
  test('different users on the same address do not block each other', async () => {
    const cfg = PUBLIC_LIMITS.messageStart
    for (let i = 0; i < cfg.perUser; i++) expect((await send('messageStart', { user: 'usr_a' })).status).toBe(201)
    expect((await send('messageStart', { user: 'usr_a' })).status).toBe(429)
    expect((await send('messageStart', { user: 'usr_b' })).status).toBe(201)
  })
  test('route groups count separately', async () => {
    for (let i = 0; i < PUBLIC_LIMITS.report.perUser; i++) await send('report', { user: 'usr_a' })
    expect((await send('report', { user: 'usr_a' })).status).toBe(429)
    expect((await send('quote', { user: 'usr_a' })).status).toBe(200)
  })
  test('a guest is limited by address', async () => {
    const cfg = PUBLIC_LIMITS.messageStart
    for (let i = 0; i < cfg.perIp; i++) expect((await send('messageStart', { ip: '198.51.100.7' })).status).toBe(201)
    expect((await send('messageStart', { ip: '198.51.100.7' })).status).toBe(429)
    expect((await send('messageStart', { ip: '198.51.100.8' })).status).toBe(201)
  })
  test('x-forwarded-for cannot reset the limit while TRUSTED_PROXY_HOPS is 0', async () => {
    const cfg = PUBLIC_LIMITS.report
    const forwarded = async (n: number) => (await handle(new Request('http://api.test/api/reports', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${n}` },
      body: JSON.stringify({ targetType: 'product', targetId: 'prd_1', reason: 'spam' }) }), socket('203.0.113.50'))).status
    for (let i = 0; i < cfg.perIp; i++) expect(await forwarded(i)).toBe(201)
    expect(await forwarded(250)).toBe(429)
  })
  test('the log line holds the route and the reason only: no address, account, email or message text', async () => {
    for (let i = 0; i <= PUBLIC_LIMITS.messageStart.perUser; i++) await send('messageStart', { user: 'usr_a', ip: '203.0.113.77' })
    for (let i = 0; i <= PUBLIC_LIMITS.report.perIp; i++) await send('report', { ip: '203.0.113.78' })
    expect(warnings).toContain(JSON.stringify({ event: 'rate_limited', route: 'POST /api/messages', reason: 'user_limit' }))
    expect(warnings).toContain(JSON.stringify({ event: 'rate_limited', route: 'POST /api/reports', reason: 'ip_limit' }))
    const text = warnings.join('\n')
    for (const secret of ['203.0.113.77', '203.0.113.78', 'usr_a', 'buyer.a@example.test', 'guest.person@example.test', 'SECRET-BODY', 'dishwasher', tokens.usr_a!])
      expect(text).not.toContain(secret)
  })
  test('Retry-After counts down within the window', async () => {
    const cfg = PUBLIC_LIMITS.quote
    for (let i = 0; i < cfg.perUser; i++) await send('quote', { user: 'usr_a' })
    const first = Number((await send('quote', { user: 'usr_a' })).headers.get('retry-after'))
    expect(first).toBe(cfg.windowMs / 1000)
    setSystemTime(new Date(START.getTime() + 4 * 60_000))
    expect(Number((await send('quote', { user: 'usr_a' })).headers.get('retry-after'))).toBe(cfg.windowMs / 1000 - 240)
  })
  test('an allowed CORS origin can read Retry-After', async () => {
    const res = await handle(new Request('http://api.test/api/checkout/quote', { method: 'POST', headers: { origin: 'http://test', 'content-type': 'application/json' }, body: '{}' }), socket('203.0.113.60'))
    expect(res.headers.get('access-control-expose-headers')).toBe('Retry-After')
  })
})
