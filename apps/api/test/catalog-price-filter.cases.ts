import { beforeEach, describe, expect, mock, test } from 'bun:test'

// Imported only in the child process. A fake database answers the Shop All listing query with four synthetic listings.
// fromPriceCents: A = 1000, B = 2000 (sale price), C = 3000 (lowest option price), D = 8000.
const config: any = {}
let listingQueries = 0
const shop = { s_slug: 'shop-a', s_name: 'Shop A', s_city: 'Richmond', s_state: 'VA', s_logo: '', s_brand_color: '#1B63E0', s_founding: false,
  s_shipping: { flatRateCents: 600, freeOverCents: null, pickup: false, processingDays: [2, 4] }, s_verification_status: 'verified', s_rating_avg: null, s_rating_count: 0 }
const row = (id: string, priceCents: number, extra: Record<string, unknown> = {}, day = 1) => ({
  id, slug: id, shop_id: 'shp_a', title: 'Listing ' + id, category: 'ceramics', description: '', materials: '', price_cents: priceCents, sale_price_cents: null,
  stock: 5, tags: ['handmade'], images: ['https://img.example.test/' + id + '.jpg'], video_url: '', variants: null, personalization: null, processing_days: null,
  weight_oz: null, dimensions: '', status: 'published', moderation_reason: '', featured: false, rating_avg: null, rating_count: 0,
  created_at: `2026-11-0${day}T00:00:00.000Z`, updated_at: `2026-11-0${day}T00:00:00.000Z`, ...shop, ...extra })
const ROWS = [
  row('a', 1000, {}, 1),
  row('b', 2500, { sale_price_cents: 2000 }, 2),
  row('c', 4500, { variants: { name: 'Size', options: [{ label: 'Small', priceCents: 3000 }, { label: 'Large', priceCents: 4500 }] } }, 3),
  row('d', 8000, {}, 4),
]

const sql: any = (strings: TemplateStringsArray | string[], ...values: any[]) => {
  if (!Array.isArray(strings) || !('raw' in (strings as any))) return { fragment: 'list' } // sql(ids)
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (text.startsWith('select p.*,')) return { fragment: 'listing-select' }
  if (values.some((v) => v?.fragment === 'listing-select')) { listingQueries++; return Promise.resolve(structuredClone(ROWS)) }
  if (text.startsWith('select ')) throw new Error(`Unexpected fixture SQL: ${text}`)
  return { fragment: text }
}
sql.begin = async () => { throw new Error('No transaction expected') }
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }

const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in this suite') })
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_fixture`, audit: mock(async () => {}), getSettings: async () => ({ platformFeeRate: 0.05 }), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/connect-onboarding', () => ({ startConnectOnboarding: forbiddenExternal, refreshConnectStatus: forbiddenExternal }))
mock.module('../src/lib/services', () => ({
  stripe: forbiddenExternal, stripeEnabled: () => false, sendMail: mock(async () => {}), mailLayout: (_t: string, body: string) => body,
  storeFile: forbiddenExternal, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')

beforeEach(() => {
  for (const key of Object.keys(config)) delete config[key]
  Object.assign(config, { jwtSecret: crypto.randomUUID(), accessTtlSec: 900, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test', cookieSameSite: 'Lax', nodeEnv: 'test' })
  listingQueries = 0
})
const get = async (query: string) => {
  const res = await handle(new Request('http://api.test/api/products' + query))
  return { status: res.status, json: await res.json() as any }
}
const ids = (json: any) => json.data.map((p: any) => p.id).sort()

describe('GET /api/products price range (integer cents, inclusive, on fromPriceCents)', () => {
  test('without a range every listing is returned; fields are unchanged', async () => {
    const res = await get('')
    expect(res.status).toBe(200); expect(ids(res.json)).toEqual(['a', 'b', 'c', 'd']); expect(res.json.meta.total).toBe(4)
    expect(res.json.data.find((p: any) => p.id === 'c').fromPriceCents).toBe(3000)
  })
  test.each([
    ['?minPriceCents=2000', ['b', 'c', 'd']],
    ['?maxPriceCents=2000', ['a', 'b']],
    ['?minPriceCents=1500&maxPriceCents=3000', ['b', 'c']],
    ['?minPriceCents=3000&maxPriceCents=3000', ['c']],
    ['?minPriceCents=0', ['a', 'b', 'c', 'd']],
    ['?minPriceCents=9000', []],
    ['?minPriceCents=&maxPriceCents=', ['a', 'b', 'c', 'd']],
  ])('%s', async (query, expected) => {
    const res = await get(query)
    expect(res.status).toBe(200); expect(ids(res.json)).toEqual(expected); expect(res.json.meta.total).toBe(expected.length)
  })
  test('the range combines with sorting and paging', async () => {
    const res = await get('?minPriceCents=1500&sort=price-desc&limit=1')
    expect(res.json.data.map((p: any) => p.id)).toEqual(['d']); expect(res.json.meta.total).toBe(3)
  })
  test.each([
    ['?minPriceCents=-1', 'minPriceCents'], ['?minPriceCents=1.5', 'minPriceCents'], ['?minPriceCents=abc', 'minPriceCents'],
    ['?maxPriceCents=1e3', 'maxPriceCents'], ['?maxPriceCents=10000001', 'maxPriceCents'], ['?maxPriceCents=%2010', 'maxPriceCents'],
    ['?minPriceCents=5000&maxPriceCents=4000', 'maxPriceCents'],
  ])('%s is a 422 on %s and never queries the database', async (query, field) => {
    const res = await get(query)
    expect(res.status).toBe(422); expect(res.json.error.code).toBe('VALIDATION_ERROR')
    expect(res.json.error.details).toEqual([expect.objectContaining({ field })])
    expect(listingQueries).toBe(0)
  })
  test('both bounds invalid report both fields', async () => {
    const res = await get('?minPriceCents=x&maxPriceCents=y')
    expect(res.json.error.details.map((d: any) => d.field)).toEqual(['minPriceCents', 'maxPriceCents'])
  })
})
