// Live carrier rates at checkout (lib/live-rates.ts): offline, with an in-memory quote store and the fake Shippo client.
import { describe, expect, test } from 'bun:test'
import { checkChosenRates, fullDestination, liveCandidate, liveRatesFor, rateContextHash, RATE_QUOTE_TTL_MS, shopRateOptions, type LiveRateDeps, type QuoteShop } from '../src/lib/live-rates'
import type { RateQuoteRow, ShippingStore } from '../src/lib/shipping-store'
import { createFakeShippo, ShippoError } from '../src/lib/shippo'

const dest = { line1: '12 Main St', city: 'Austin', state: 'TX', zip: '78701' }
const shop = (over: Partial<QuoteShop> = {}): QuoteShop => ({ shopId: 'shop_a', delivery: 'ship', liveRates: true, flatRateCents: 800, freeOverCents: null, subtotalCents: 3000, items: [{ productId: 'p1', variant: null, quantity: 2 }], ...over })
const shipFrom = { id: 'a1', shop_id: 'shop_a', kind: 'ship_from', name: 'Maker', line1: '1 Elm', line2: null, city: 'Dallas', state: 'TX', zip: '75201', phone: null, is_home_address: false, home_ack_at: null, shippo_address_id: null, validated_at: null }
const preset = { id: 'pp1', shop_id: 'shop_a', name: 'Box', length_tenths_in: 100, width_tenths_in: 80, height_tenths_in: 40, weight_oz: 8 }

function setup(opts: { fail?: ShippoError; noPreset?: boolean; missingTable?: boolean } = {}) {
  const quotes: RateQuoteRow[] = []
  let clock = new Date('2026-12-15T12:00:00Z'), n = 0
  const rateCalls: any[] = []
  const fake = createFakeShippo({ fail: opts.fail, rates: [
    { rateId: 'r_ups', carrier: 'UPS', serviceToken: 'ups_ground', serviceName: 'Ground', amountCents: 1210, estimatedDays: 3 },
    { rateId: 'r_usps', carrier: 'USPS', serviceToken: 'usps_ground_advantage', serviceName: 'Ground Advantage', amountCents: 545, estimatedDays: 4 },
  ] })
  const rates = fake.client.rates.bind(fake.client)
  fake.client.rates = async (input) => { rateCalls.push(input); return rates(input) }
  const gone = () => { if (opts.missingTable) throw Object.assign(new Error('relation does not exist'), { code: '42P01' }) }
  const store = {
    async freshQuotes(shopId: string, hash: string, now: Date) { gone(); return quotes.filter((q) => q.shop_id === shopId && q.context_hash === hash && !q.consumed_by_vendor_order_id && q.expires_at > now) },
    async saveQuotes(rows: any[]) { gone(); quotes.push(...rows.map((r) => ({ ...r, consumed_by_vendor_order_id: null }))) },
    async quotesByIds(ids: string[]) { gone(); return quotes.filter((q) => ids.includes(q.id)) },
    async rateContext() { gone(); return { shipFrom: shipFrom as any, preset: opts.noPreset ? null : preset, weights: { p1: 10.2 } } },
  } as unknown as ShippingStore
  const logs: any[] = []
  const deps: LiveRateDeps = { store, shippo: fake.client, newId: (p) => `${p}_${++n}`, now: () => clock, log: (e) => logs.push(e) }
  return { deps, quotes, rateCalls, logs, advance: (ms: number) => { clock = new Date(clock.getTime() + ms) } }
}

describe('live rate eligibility', () => {
  test('needs a full US street address', () => {
    expect(fullDestination(dest)).toBe(true)
    expect(fullDestination({ state: 'TX', zip: '78701' })).toBe(false)
    expect(fullDestination({ ...dest, state: 'tx' })).toBe(false)
    expect(fullDestination({ ...dest, zip: '7870' })).toBe(false)
  })
  test('only shipping shops that switched it on and would charge', () => {
    expect(liveCandidate(shop())).toBe(true)
    expect(liveCandidate(shop({ liveRates: false }))).toBe(false)
    expect(liveCandidate(shop({ delivery: 'pickup' }))).toBe(false)
    expect(liveCandidate(shop({ flatRateCents: 0 }))).toBe(false)
    expect(liveCandidate(shop({ freeOverCents: 2500 }))).toBe(false) // free-shipping promise wins
  })
  test('the context hash follows the bag and the address, not their order or case', () => {
    const a = rateContextHash('shop_a', dest, [{ productId: 'p1', variant: null, quantity: 1 }, { productId: 'p2', variant: 'Red', quantity: 1 }])
    const b = rateContextHash('shop_a', { ...dest, line1: ' 12  MAIN st ' }, [{ productId: 'p2', variant: 'Red', quantity: 1 }, { productId: 'p1', variant: null, quantity: 1 }])
    expect(a).toBe(b)
    expect(rateContextHash('shop_a', dest, [{ productId: 'p1', variant: null, quantity: 2 }])).not.toBe(rateContextHash('shop_a', dest, [{ productId: 'p1', variant: null, quantity: 1 }]))
    expect(rateContextHash('shop_a', { ...dest, zip: '78702' }, [])).not.toBe(rateContextHash('shop_a', dest, []))
  })
})

describe('shopRateOptions', () => {
  test('asks Shippo once, stores the quotes and reuses them while fresh', async () => {
    const t = setup()
    const first = await shopRateOptions(shop(), dest, t.deps)
    expect(first.map((o) => o.amountCents)).toEqual([1210, 545])
    expect(t.quotes).toHaveLength(2)
    expect(t.rateCalls[0].parcel).toEqual({ lengthTenthsIn: 100, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 22 }) // ceil(10.2) × 2 beats the preset's 8 oz
    const again = await shopRateOptions(shop(), dest, t.deps)
    expect(again.map((o) => o.quoteId)).toEqual(first.map((o) => o.quoteId))
    expect(t.rateCalls).toHaveLength(1)
    t.advance(RATE_QUOTE_TTL_MS + 1)
    await shopRateOptions(shop(), dest, t.deps)
    expect(t.rateCalls).toHaveLength(2)
  })
  test('falls back to the flat rate without Shippo, a preset, a full address or the 0022 tables', async () => {
    expect(await shopRateOptions(shop(), dest, { ...setup().deps, shippo: null })).toEqual([])
    expect(await shopRateOptions(shop(), dest, setup({ noPreset: true }).deps)).toEqual([])
    expect(await shopRateOptions(shop(), { state: 'TX', zip: '78701' }, setup().deps)).toEqual([])
    expect(await shopRateOptions(shop(), dest, setup({ missingTable: true }).deps)).toEqual([])
  })
  test('a Shippo error is logged and falls back', async () => {
    const t = setup({ fail: new ShippoError(503, 'UPSTREAM') })
    expect(await shopRateOptions(shop(), dest, t.deps)).toEqual([])
    expect(t.logs[0].shopId).toBe('shop_a')
  })
})

describe('liveRatesFor', () => {
  test('selects the buyer choice when offered, otherwise the cheapest', async () => {
    const t = setup()
    const cheap = await liveRatesFor([shop(), shop({ shopId: 'shop_b', liveRates: false })], dest, {}, t.deps)
    expect(Object.keys(cheap.options)).toEqual(['shop_a'])
    expect(cheap.selected.shop_a.amountCents).toBe(545)
    const ups = cheap.options.shop_a.find((o) => o.carrier === 'UPS')!
    const picked = await liveRatesFor([shop()], dest, { shop_a: { quoteId: ups.quoteId } }, t.deps)
    expect(picked.selected.shop_a.amountCents).toBe(1210)
    const bogus = await liveRatesFor([shop()], dest, { shop_a: { quoteId: 'rq_other' } }, t.deps)
    expect(bogus.selected.shop_a.amountCents).toBe(545)
  })
})

describe('checkChosenRates', () => {
  test('returns the stored amount, never a client amount', async () => {
    const t = setup()
    const { options } = await liveRatesFor([shop()], dest, {}, t.deps)
    const q = options.shop_a[0]
    expect(await checkChosenRates([shop()], dest, { shop_a: { quoteId: q.quoteId, amountCents: 1 } as any }, t.deps)).toEqual({ shop_a: { quoteId: q.quoteId, amountCents: 1210 } })
  })
  test('ignores shops that are not live candidates and non-string ids', async () => {
    const t = setup()
    expect(await checkChosenRates([shop({ liveRates: false })], dest, { shop_a: { quoteId: 'rq_1' } }, t.deps)).toEqual({})
    expect(await checkChosenRates([shop()], dest, { shop_a: { quoteId: 42 } }, t.deps)).toEqual({})
  })
  test('an expired or used quote is SHIPPING_RATE_EXPIRED', async () => {
    const t = setup()
    const { options } = await liveRatesFor([shop()], dest, {}, t.deps)
    const id = options.shop_a[0].quoteId
    t.advance(RATE_QUOTE_TTL_MS)
    await expect(checkChosenRates([shop()], dest, { shop_a: { quoteId: id } }, t.deps)).rejects.toMatchObject({ rateCode: 'SHIPPING_RATE_EXPIRED', shops: ['shop_a'] })
    const u = setup()
    const fresh = await liveRatesFor([shop()], dest, {}, u.deps)
    u.quotes[0].consumed_by_vendor_order_id = 'vo_1'
    await expect(checkChosenRates([shop()], dest, { shop_a: { quoteId: fresh.options.shop_a[0].quoteId } }, u.deps)).rejects.toMatchObject({ rateCode: 'SHIPPING_RATE_EXPIRED' })
  })
  test('a changed bag, address, shop or unknown id is SHIPPING_RATE_CHANGED', async () => {
    const t = setup()
    const { options } = await liveRatesFor([shop()], dest, {}, t.deps)
    const id = options.shop_a[0].quoteId
    await expect(checkChosenRates([shop({ items: [{ productId: 'p1', variant: null, quantity: 3 }] })], dest, { shop_a: { quoteId: id } }, t.deps)).rejects.toMatchObject({ rateCode: 'SHIPPING_RATE_CHANGED' })
    await expect(checkChosenRates([shop()], { ...dest, zip: '78702' }, { shop_a: { quoteId: id } }, t.deps)).rejects.toMatchObject({ rateCode: 'SHIPPING_RATE_CHANGED' })
    await expect(checkChosenRates([shop({ shopId: 'shop_b' })], dest, { shop_b: { quoteId: id } }, t.deps)).rejects.toMatchObject({ rateCode: 'SHIPPING_RATE_CHANGED', shops: ['shop_b'] })
    await expect(checkChosenRates([shop()], dest, { shop_a: { quoteId: 'rq_missing' } }, t.deps)).rejects.toMatchObject({ rateCode: 'SHIPPING_RATE_CHANGED' })
  })
  test('before 0022 the check is a no-op', async () => {
    expect(await checkChosenRates([shop()], dest, { shop_a: { quoteId: 'rq_1' } }, setup({ missingTable: true }).deps)).toEqual({})
  })
})
