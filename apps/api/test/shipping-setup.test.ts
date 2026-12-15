// Seller shipping setup (migration 0022; routes/shipping.ts) against an in-memory store and a fake Shippo client.
// The SQL itself is exercised by shipping.integration.ts on a disposable cluster.
import { describe, expect, test } from 'bun:test'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { shippingRoutes, type ShippingDeps } from '../src/routes/shipping'
import type { AddressRow, PresetRow, ShippingStore } from '../src/lib/shipping-store'
import { createFakeShippo, ShippoError, type ShippoClient } from '../src/lib/shippo'

const ADDR = { name: 'Clay & Co', line1: '1 Main St', city: 'Austin', state: 'tx', zip: '78701' }
const PRESET = { name: 'Mug box', lengthTenthsIn: 100, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 12 }

function setup(opts: { shippo?: ShippoClient | null; missingTables?: boolean; shopStatus?: string } = {}) {
  const addresses: AddressRow[] = [], presets: PresetRow[] = [], audits: string[] = [], logs: any[] = []
  const shops: Record<string, { id: string; status: string; shipping: Record<string, any> }> = {
    usr_s: { id: 'shp_1', status: opts.shopStatus ?? 'approved', shipping: { flatRateCents: 600, freeOverCents: null, pickup: false, processingDays: [2, 4] } },
    usr_o: { id: 'shp_2', status: 'approved', shipping: { flatRateCents: 500 } },
  }
  let seq = 0
  const mem: ShippingStore = {
    async addresses(shopId) { return addresses.filter((a) => a.shop_id === shopId) },
    async saveAddress(shopId, kind, id, a) {
      const i = addresses.findIndex((x) => x.shop_id === shopId && x.kind === kind)
      const row = { ...(i >= 0 ? addresses[i]! : { id, shop_id: shopId, kind }), ...a } as AddressRow
      if (i >= 0) addresses[i] = row; else addresses.push(row); return row
    },
    async deleteAddress(shopId, kind) { const i = addresses.findIndex((x) => x.shop_id === shopId && x.kind === kind); if (i >= 0) addresses.splice(i, 1); return i >= 0 },
    async presets(shopId) { return presets.filter((p) => p.shop_id === shopId) },
    async createPreset(shopId, id, p) { const row = { id, shop_id: shopId, ...p }; presets.push(row); return row },
    async updatePreset(shopId, id, p) { const row = presets.find((x) => x.shop_id === shopId && x.id === id); if (!row) return null; Object.assign(row, p); return row },
    async deletePreset(shopId, id) { const i = presets.findIndex((x) => x.shop_id === shopId && x.id === id); if (i >= 0) presets.splice(i, 1); return i >= 0 },
    async mergeShopShipping(shopId, patch) { const s = Object.values(shops).find((x) => x.id === shopId)!; s.shipping = { ...s.shipping, ...patch }; return s.shipping },
    async freshQuotes() { return [] }, async saveQuotes() {}, async quotesByIds() { return [] },
    async rateContext() { return { shipFrom: null, preset: null, weights: {} } },
    async labelOrder() { return null }, async activeShipment() { return null }, async shipment() { return null }, async activeShipments() { return [] },
    async withLabelLock(_id, fn) { return fn(mem) }, async recordLabel() { return '' }, async requestVoid() { return '' }, async settleVoid() { return '' },
  }
  const missing = () => { throw Object.assign(new Error('relation does not exist'), { errno: '42P01' }) }
  const store = opts.missingTables ? (new Proxy(mem, { get: (t, k) => (k === 'mergeShopShipping' ? (t as any)[k] : missing) }) as ShippingStore) : mem
  const deps: ShippingDeps = {
    store,
    async requireSellerShop(ctx, access) {
      const u = ctx.req.headers.get('x-test-user') || ''
      const shop = shops[u]; if (!shop) throw new ApiError(401, 'UNAUTHENTICATED', 'x')
      if (access === 'shop' && !['approved', 'pending'].includes(shop.status)) throw new ApiError(403, 'SHOP_NOT_ACTIVE', 'x')
      return { shop, user: { id: u, email: u + '@example.test' } }
    },
    shippo: opts.shippo === undefined ? createFakeShippo().client : opts.shippo,
    audit: async (_a, action) => { audits.push(action) }, log: (e) => { logs.push(e) },
    newId: (p) => `${p}_${++seq}`, now: () => new Date('2026-12-20T15:00:00Z'),
  }
  const r = new Router(); shippingRoutes(r, deps)
  async function call(method: string, path: string, u = 'usr_s', body: any = {}) {
    const url = new URL('http://api.test' + path)
    const m = r.match(method, url.pathname)
    if (!m || m === 'method') return { status: 404, body: null as any }
    const ctx = { req: new Request(url, { method, headers: { 'x-test-user': u } }), url, params: m.params, query: url.searchParams, body, ip: '127.0.0.1', cookies: {}, setCookie: [] } as Ctx
    try { return { status: 200, body: { data: await m.handler(ctx) as any } } }
    catch (e) { if (e instanceof ApiError) return { status: e.status, body: { error: { code: e.code, details: e.details } } }; throw e }
  }
  return { call, addresses, presets, shops, audits, logs }
}

describe('seller shipping setup', () => {
  test('empty setup lists what is missing', async () => {
    const t = setup()
    const r = await t.call('GET', '/api/seller/shipping/setup')
    expect(r.body.data).toMatchObject({ available: true, liveRates: false, shipFrom: null, returnAddress: null, parcelPresets: [], missing: ['shipFrom', 'parcelPreset', 'defaultParcelPreset'] })
  })
  test('without Shippo or without 0022 the setup is unavailable, and writes answer 503 without the tables', async () => {
    expect((await setup({ shippo: null }).call('GET', '/api/seller/shipping/setup')).body.data.available).toBe(false)
    const t = setup({ missingTables: true })
    expect((await t.call('GET', '/api/seller/shipping/setup')).body.data).toMatchObject({ available: false, liveRates: false, parcelPresets: [] })
    const w = await t.call('PUT', '/api/seller/shipping/addresses/ship-from', 'usr_s', ADDR)
    expect([w.status, w.body.error.code]).toEqual([503, 'FEATURE_UNAVAILABLE'])
  })
  test('ship-from address: validated through Shippo, state upper-cased, private DTO', async () => {
    const t = setup()
    const r = await t.call('PUT', '/api/seller/shipping/addresses/ship-from', 'usr_s', { ...ADDR, phone: '512 555 0100' })
    expect(r.status).toBe(200)
    expect(r.body.data).toEqual({ name: 'Clay & Co', line1: '1 Main St', line2: '', city: 'Austin', state: 'TX', zip: '78701', phone: '512 555 0100', isHomeAddress: false, homeAddressAcknowledged: false, validated: true })
    expect(t.addresses[0]).toMatchObject({ shop_id: 'shp_1', kind: 'ship_from', shippo_address_id: 'adr_fake' })
    expect(t.audits).toEqual(['Ship-from address updated'])
    // Another seller never sees it.
    expect((await t.call('GET', '/api/seller/shipping/setup', 'usr_o')).body.data.shipFrom).toBeNull()
  })
  test('field validation', async () => {
    const r = await setup().call('PUT', '/api/seller/shipping/addresses/ship-from', 'usr_s', { name: '', line1: '', city: '', state: 'Texas', zip: '787', phone: 'call me' })
    expect(r.status).toBe(422)
    expect(r.body.error.details.map((d: any) => d.field).sort()).toEqual(['city', 'line1', 'name', 'phone', 'state', 'zip'])
  })
  test('an address Shippo cannot verify is refused; a Shippo outage stores it unverified and logs only status and code', async () => {
    const bad = createFakeShippo(); bad.client.validateAddress = async () => ({ valid: false, residential: null, addressId: null })
    expect((await setup({ shippo: bad.client }).call('PUT', '/api/seller/shipping/addresses/ship-from', 'usr_s', ADDR)).status).toBe(422)
    const down = setup({ shippo: createFakeShippo({ fail: new ShippoError(0, 'TIMEOUT') }).client })
    const r = await down.call('PUT', '/api/seller/shipping/addresses/ship-from', 'usr_s', ADDR)
    expect([r.status, r.body.data.validated]).toEqual([200, false])
    expect(down.logs).toEqual([{ event: 'shippo_error', httpStatus: 0, shippoCode: 'TIMEOUT' }])
    expect(JSON.stringify(down.logs)).not.toContain('Main St')
  })
  test('a home return address needs the acknowledgement (rule 7)', async () => {
    const t = setup()
    const no = await t.call('PUT', '/api/seller/shipping/addresses/return', 'usr_s', { ...ADDR, isHomeAddress: true })
    expect([no.status, no.body.error.details[0].field]).toEqual([422, 'homeAddressAcknowledged'])
    const yes = await t.call('PUT', '/api/seller/shipping/addresses/return', 'usr_s', { ...ADDR, isHomeAddress: true, homeAddressAcknowledged: true })
    expect(yes.body.data).toMatchObject({ isHomeAddress: true, homeAddressAcknowledged: true })
    expect(t.addresses[0]!.home_ack_at).toBeInstanceOf(Date)
    expect((await t.call('PUT', '/api/seller/shipping/addresses/office', 'usr_s', ADDR)).status).toBe(404)
  })
  test('suspended shops cannot change shipping', async () => {
    expect((await setup({ shopStatus: 'suspended' }).call('PUT', '/api/seller/shipping/addresses/ship-from', 'usr_s', ADDR)).status).toBe(403)
  })
  test('parcel presets: integers only, first becomes default, limit, own shop only', async () => {
    const t = setup()
    expect((await t.call('POST', '/api/seller/shipping/presets', 'usr_s', { ...PRESET, lengthTenthsIn: 10.5 })).status).toBe(422)
    const a = await t.call('POST', '/api/seller/shipping/presets', 'usr_s', PRESET)
    expect(a.body.data).toEqual({ id: 'pkg_1', ...PRESET })
    expect(t.shops.usr_s!.shipping.defaultParcelPresetId).toBe('pkg_1')
    await t.call('POST', '/api/seller/shipping/presets', 'usr_s', { ...PRESET, name: 'Big' })
    expect(t.shops.usr_s!.shipping.defaultParcelPresetId).toBe('pkg_1')
    for (let i = 0; i < 8; i++) await t.call('POST', '/api/seller/shipping/presets', 'usr_s', PRESET)
    expect((await t.call('POST', '/api/seller/shipping/presets', 'usr_s', PRESET)).body.error.code).toBe('TOO_MANY_PRESETS')
    expect((await t.call('PUT', '/api/seller/shipping/presets/pkg_1', 'usr_o', PRESET)).status).toBe(404)
    expect((await t.call('DELETE', '/api/seller/shipping/presets/pkg_1', 'usr_o')).status).toBe(404)
    const u = await t.call('PUT', '/api/seller/shipping/presets/pkg_1', 'usr_s', { ...PRESET, weightOz: 20 })
    expect(u.body.data.weightOz).toBe(20)
  })
  test('live rates: needs Shippo, ship-from and a default package; then on; guarded deletes', async () => {
    const t = setup()
    const early = await t.call('PUT', '/api/seller/shipping/live-rates', 'usr_s', { liveRates: true })
    expect([early.status, early.body.error.code, early.body.error.details.map((d: any) => d.field)]).toEqual([409, 'LIVE_RATES_INCOMPLETE', ['shipFrom', 'defaultParcelPresetId']])
    await t.call('PUT', '/api/seller/shipping/addresses/ship-from', 'usr_s', ADDR)
    await t.call('POST', '/api/seller/shipping/presets', 'usr_s', PRESET)
    const on = await t.call('PUT', '/api/seller/shipping/live-rates', 'usr_s', { liveRates: true })
    expect(on.body.data).toMatchObject({ liveRates: true, defaultParcelPresetId: 'pkg_2', missing: [] })
    expect(t.shops.usr_s!.shipping).toMatchObject({ flatRateCents: 600, liveRates: true, defaultParcelPresetId: 'pkg_2' })
    expect((await t.call('DELETE', '/api/seller/shipping/addresses/ship-from')).body.error.code).toBe('LIVE_RATES_ON')
    expect((await t.call('DELETE', '/api/seller/shipping/presets/pkg_2')).body.error.code).toBe('PRESET_IN_USE')
    expect((await t.call('PUT', '/api/seller/shipping/live-rates', 'usr_s', { liveRates: true, defaultParcelPresetId: 'pkg_nope' })).status).toBe(422)
    const off = await t.call('PUT', '/api/seller/shipping/live-rates', 'usr_s', { liveRates: false })
    expect(off.body.data.liveRates).toBe(false)
    expect((await t.call('DELETE', '/api/seller/shipping/presets/pkg_2')).body.data.removed).toBe(true)
    expect(t.shops.usr_s!.shipping.defaultParcelPresetId).toBeNull()
  })
  test('live rates cannot be turned on without Shippo', async () => {
    expect((await setup({ shippo: null }).call('PUT', '/api/seller/shipping/live-rates', 'usr_s', { liveRates: true })).body.error.code).toBe('SHIPPING_UNAVAILABLE')
  })
})
