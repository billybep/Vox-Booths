import { beforeEach, describe, expect, mock, test } from 'bun:test'

// POST /api/reviews/photos and the photos of POST /api/reviews, against a fake database (imported only in the child).
const config: any = { jwtSecret: crypto.randomUUID() + crypto.randomUUID(), accessTtlSec: 3600, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test',
  cookieSameSite: 'Lax', nodeEnv: 'test', trustedProxyHops: 0, publicUrl: 'https://api.example.test', s3: null, mediaUrlAllowlist: [] }
const USERS: Record<string, any> = {
  usr_a: { id: 'usr_a', email: 'buyer.a@example.test', full_name: 'Avery Buyer', role: 'buyer', staff_role: null, shop_id: null, status: 'active' },
  usr_b: { id: 'usr_b', email: 'buyer.b@example.test', full_name: 'Blake Buyer', role: 'buyer', staff_role: null, shop_id: null, status: 'active' },
}
const VOS: Record<string, any> = {
  vo_1: { id: 'vo_1', shop_id: 'shp_1', status: 'delivered', buyer_id: 'usr_a', access_key: 'key_1', items: [{ productId: 'prd_1' }], contact: { fullName: 'Avery Buyer' } },
  vo_2: { id: 'vo_2', shop_id: 'shp_1', status: 'shipped', buyer_id: 'usr_a', access_key: 'key_2', items: [{ productId: 'prd_1' }], contact: { fullName: 'Avery Buyer' } },
}
let inserts: { text: string; values: unknown[] }[] = []
let insertError: any = null
const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
  if (!Array.isArray(strings) || !('raw' in (strings as any))) return { fragment: 'list' }
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  if (text.startsWith('select auth_session_active(')) return Promise.resolve([{ active: true }])
  if (text.startsWith('select * from users where id =')) return Promise.resolve(USERS[String(values[0])] ? [USERS[String(values[0])]] : [])
  if (text.startsWith('select vo.*, o.buyer_id')) return Promise.resolve(VOS[String(values[0])] ? [VOS[String(values[0])]] : [])
  if (text.startsWith('insert into reviews')) {
    inserts.push({ text, values })
    if (insertError) return Promise.reject(insertError)
    const photos = text.includes('photos)') ? JSON.parse(String(values[8])) : undefined
    return Promise.resolve([{ id: values[0], product_id: values[1], shop_id: values[2], vendor_order_id: values[3], author_name: values[5], rating: values[6], body: values[7], reply: null, created_at: '2026-12-14T00:00:00Z', ...(photos ? { photos } : {}) }])
  }
  throw new Error(`Unexpected fixture SQL: ${text}`)
}
sql.begin = async () => { throw new Error('No transaction is expected in this suite') }
const forbidden = mock(async () => { throw new Error('External calls are forbidden in this suite') })
const storeFile = mock(async (_f: File, key: string) => `https://api.example.test/uploads/${key.replace(/\//g, '_')}`)
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({ sql, uid: (p: string) => `${p}_fixture`, audit: mock(async () => {}), getSettings: async () => ({}), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v }))
mock.module('../src/lib/connect-onboarding', () => ({ startConnectOnboarding: forbidden, refreshConnectStatus: forbidden }))
mock.module('../src/lib/services', () => ({ stripe: forbidden, stripeEnabled: () => false, sendMail: mock(async () => {}), mailLayout: (_t: string, b: string) => b, storeFile, verifyStripeSignature: forbidden, verifyStripeWebhook: forbidden, UPLOAD_DIR: '' }))
globalThis.fetch = forbidden as unknown as typeof fetch
const { handle } = await import('../src/index')
const { signAccess } = await import('../src/lib/auth')
const { resetPublicLimits } = await import('../src/lib/public-limits')
const tokens: Record<string, string> = { usr_a: await signAccess('usr_a', 'ls_a'), usr_b: await signAccess('usr_b', 'ls_b') }

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, ...new Array(48).fill(0)])
const MP4 = new Uint8Array([0, 0, 0, 32, ...Buffer.from('ftypmp42'), ...new Array(52).fill(0)])
const socket = { requestIP: () => ({ address: '203.0.113.7' }) }
const call = async (path: string, body: FormData | object, user?: string) => {
  const headers: Record<string, string> = user ? { authorization: `Bearer ${tokens[user]}` } : {}
  if (!(body instanceof FormData)) headers['content-type'] = 'application/json'
  const res = await handle(new Request('http://api.test' + path, { method: 'POST', headers, body: body instanceof FormData ? body : JSON.stringify(body) }), socket as any)
  return { status: res.status, json: await res.json() as any }
}
const upload = (fields: Record<string, string>, bytes = PNG, user?: string) => {
  const f = new FormData(); f.set('file', new File([bytes], 'x.png', { type: 'image/png' })); for (const [k, v] of Object.entries(fields)) f.set(k, v)
  return call('/api/reviews/photos', f, user)
}
const photo = (vo: string, n = 1) => `https://api.example.test/uploads/reviews_${vo}_rp_${n}.png`

beforeEach(() => { inserts = []; insertError = null; storeFile.mockClear(); resetPublicLimits() })

describe('POST /api/reviews/photos', () => {
  test('the signed-in buyer of a delivered order uploads a photo stored under that order', async () => {
    const r = await upload({ vendorOrderId: 'vo_1' }, PNG, 'usr_a')
    expect(r.status).toBe(201)
    expect(r.json.data).toEqual({ url: 'https://api.example.test/uploads/reviews_vo_1_rp_fixture.png', type: 'image/png', bytes: PNG.length })
    expect((storeFile.mock.calls[0] as any)[1]).toBe('reviews/vo_1/rp_fixture.png')
  })
  test('a guest uses the order key', async () => expect((await upload({ vendorOrderId: 'vo_1', key: 'key_1' })).status).toBe(201))
  test('someone else is refused before anything is stored', async () => {
    expect((await upload({ vendorOrderId: 'vo_1' }, PNG, 'usr_b')).status).toBe(403)
    expect((await upload({ vendorOrderId: 'vo_1', key: 'wrong' })).status).toBe(403)
    expect((await upload({ vendorOrderId: 'vo_missing', key: 'key_1' })).status).toBe(404)
    expect(storeFile).not.toHaveBeenCalled()
  })
  test('an order not delivered yet is 409 NOT_DELIVERED', async () => {
    const r = await upload({ vendorOrderId: 'vo_2' }, PNG, 'usr_a')
    expect([r.status, r.json.error.code]).toEqual([409, 'NOT_DELIVERED'])
  })
  test('videos and files without a photo are 422', async () => {
    expect((await upload({ vendorOrderId: 'vo_1' }, MP4, 'usr_a')).status).toBe(422)
    const f = new FormData(); f.set('vendorOrderId', 'vo_1')
    expect((await call('/api/reviews/photos', f, 'usr_a')).status).toBe(422)
    expect(storeFile).not.toHaveBeenCalled()
  })
})

describe('POST /api/reviews with photos', () => {
  const review = (extra: object = {}) => ({ vendorOrderId: 'vo_1', productId: 'prd_1', rating: 5, body: 'Lovely mug', ...extra })
  test('without photos the insert names no photos column (works before 0019) and the review is a verified purchase', async () => {
    const r = await call('/api/reviews', review(), 'usr_a')
    expect(r.status).toBe(201)
    expect(inserts[0]!.text).not.toContain('photos')
    expect(r.json.data).toMatchObject({ photos: [], verifiedPurchase: true, authorName: 'Avery B.' })
  })
  test('this order\'s photos are stored and returned', async () => {
    const photos = [photo('vo_1', 1), photo('vo_1', 2)]
    const r = await call('/api/reviews', review({ photos }), 'usr_a')
    expect(r.status).toBe(201)
    expect(inserts[0]!.text).toContain('photos')
    expect(JSON.parse(String(inserts[0]!.values[8]))).toEqual(photos)
    expect(r.json.data.photos).toEqual(photos)
  })
  test.each([
    ['four photos', [1, 2, 3, 4].map((n) => photo('vo_1', n))],
    ['another order\'s photo', [photo('vo_2')]],
    ['an outside link', ['https://evil.example.test/a.png']],
  ])('%s is 422 on photos and nothing is written', async (_l, photos) => {
    const r = await call('/api/reviews', review({ photos }), 'usr_a')
    expect([r.status, r.json.error.details?.[0]?.field]).toEqual([422, 'photos'])
    expect(inserts).toHaveLength(0)
  })
  test('photos sent before migration 0019 is applied: 503 REVIEW_PHOTOS_UNAVAILABLE, not "already reviewed"', async () => {
    insertError = Object.assign(new Error('column "photos" does not exist'), { errno: '42703' })
    const r = await call('/api/reviews', review({ photos: [photo('vo_1')] }), 'usr_a')
    expect([r.status, r.json.error.code]).toEqual([503, 'REVIEW_PHOTOS_UNAVAILABLE'])
  })
  test('a second review of the same item is still 409 ALREADY_REVIEWED', async () => {
    insertError = Object.assign(new Error('duplicate key'), { errno: '23505' })
    const r = await call('/api/reviews', review(), 'usr_a')
    expect([r.status, r.json.error.code]).toEqual([409, 'ALREADY_REVIEWED'])
  })
})
