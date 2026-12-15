import { describe, expect, mock, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '../src/lib/settings-defaults'

// Imported only in the child process. A fake database returns one synthetic listing (19.99) from one shop with a 6.00 flat
// shipping rate, and getSettings returns the shipped defaults, so these tests exercise lib/quote.ts with the real rate table.
const row = {
  id: 'prd_fixture', slug: 'fixture', shop_id: 'shp_fixture', title: 'Fixture mug', price_cents: 1999, sale_price_cents: null, stock: 10,
  images: ['https://img.example.test/fixture.jpg'], variants: null, personalization: null, processing_days: null, status: 'published',
  shop_status: 'approved', shop_shipping: { flatRateCents: 600, freeOverCents: null, pickup: false, processingDays: [2, 4] },
  s_slug: 'fixture-shop', s_name: 'Fixture Shop', s_city: 'Richmond', s_state: 'VA', s_logo: '', s_brand_color: '#1B63E0', s_founding: false,
  s_verification_status: 'verified',
}
const sql: any = (strings: TemplateStringsArray | unknown[], ..._values: unknown[]) => {
  if (!Array.isArray(strings) || !('raw' in (strings as any))) return { fragment: 'list' } // sql(ids)
  const text = (strings as string[]).join('?').replace(/\s+/g, ' ').trim()
  if (text.startsWith('select p.*,')) return Promise.resolve([structuredClone(row)])
  throw new Error(`Unexpected fixture SQL: ${text}`)
}
sql.begin = async () => { throw new Error('No transaction expected') }
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }

mock.module('../src/lib/db', () => ({
  sql, getSettings: async () => structuredClone(DEFAULT_SETTINGS), DEFAULT_SETTINGS, uid: (p: string) => `${p}_fixture`, audit: async () => {},
}))
globalThis.fetch = (async () => { throw new Error('External calls are forbidden in this suite') }) as unknown as typeof fetch
const { buildQuote } = await import('../src/lib/quote')

const quoteTo = (state: string, quantity = 1) => buildQuote({ items: [{ productId: 'prd_fixture', quantity }], destination: { state, zip: '00000' } })
const expectIntegerCents = (q: any) => {
  for (const k of ['itemsCents', 'shippingCents', 'taxCents', 'totalCents']) expect(Number.isInteger(q[k]), k).toBe(true)
  for (const s of q.shops) for (const k of ['subtotalCents', 'shippingCents', 'taxCents', 'totalCents']) expect(Number.isInteger(s[k]), `shop ${k}`).toBe(true)
  expect(q.totalCents).toBe(q.itemsCents + q.shippingCents + q.taxCents)
}

describe('states without a state sales tax', () => {
  for (const state of ['AK', 'DE', 'MT', 'NH', 'OR']) {
    test(`${state}: taxCents is 0 and the quote is not an estimate`, async () => {
      const q: any = await quoteTo(state, 3)
      expect(q.errors).toEqual([])
      expect(q.itemsCents).toBe(5997)
      expect(q.shippingCents).toBe(600)
      expect(q.taxCents).toBe(0)
      expect(q.shops[0].taxCents).toBe(0)
      expect(q.totalCents).toBe(6597)
      expect(q.taxEstimated).toBe(false)
      expect(q.taxRegion).toBe(state)
      expectIntegerCents(q)
    })
  }
})

describe('the interim fallback stays in place', () => {
  test('a state not in the table (WY) still uses 6% of subtotal + shipping, rounded to whole cents', async () => {
    expect(DEFAULT_SETTINGS.fallbackTaxRates.WY).toBeUndefined()
    const q: any = await quoteTo('WY')
    // (1999 + 600) * 0.06 = 155.94 -> 156
    expect(q.taxCents).toBe(156)
    expect(q.totalCents).toBe(1999 + 600 + 156)
    expectIntegerCents(q)
  })

  test('no destination state still means no tax and an estimated quote', async () => {
    const q: any = await buildQuote({ items: [{ productId: 'prd_fixture', quantity: 1 }], destination: {} })
    expect(q.taxCents).toBe(0)
    expect(q.taxEstimated).toBe(true)
    expectIntegerCents(q)
  })

  test('every listed state yields integer cents', async () => {
    for (const state of Object.keys(DEFAULT_SETTINGS.fallbackTaxRates)) {
      for (const quantity of [1, 2, 7]) expectIntegerCents(await quoteTo(state, quantity))
    }
  })
})

test('the other rates are unchanged', () => {
  expect(DEFAULT_SETTINGS.fallbackTaxRates).toEqual({
    VA: 0.06, MD: 0.06, DC: 0.06, NC: 0.07, PA: 0.06, VT: 0.06, TX: 0.0825, NY: 0.08875, CA: 0.0725, TN: 0.0925, OR: 0, ME: 0.055,
    AK: 0, DE: 0, MT: 0, NH: 0,
  })
})

describe('Stripe Tax overrides (lib/stripe-tax.ts)', () => {
  const quoteWith = (over: Record<string, number> | null) => buildQuote({ items: [{ productId: 'prd_fixture', quantity: 1 }], destination: { state: 'TX', zip: '78701' } }, undefined, {}, over)
  test('a Stripe amount for every shop replaces the state rate', async () => {
    const q: any = await quoteWith({ shp_fixture: 213 })
    expect(q.taxSource).toBe('stripe'); expect(q.taxEstimated).toBe(false)
    expect(q.taxCents).toBe(213); expect(q.totalCents).toBe(1999 + 600 + 213)
  })
  test('missing, fractional or negative overrides keep the state rates', async () => {
    const base: any = await quoteWith(null)
    expect(base.taxSource).toBe('rates')
    for (const over of [{}, { shp_other: 5 }, { shp_fixture: 1.5 }, { shp_fixture: -1 }] as Record<string, number>[]) {
      const q: any = await quoteWith(over)
      expect(q.taxSource).toBe('rates'); expect(q.taxCents).toBe(base.taxCents)
    }
  })
})
