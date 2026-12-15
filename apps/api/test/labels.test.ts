// Shipping labels (migration 0022; routes/labels.ts) against an in-memory store that mirrors the 0022 money functions
// and a fake Shippo client. The SQL functions themselves are exercised by shipping.integration.ts on a disposable cluster.
import { describe, expect, test } from 'bun:test'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { labelRoutes, labelUrlAllowed, type LabelDeps } from '../src/routes/labels'
import type { AddressRow, LabelOrderRow, PresetRow, RateQuoteRow, ShipmentRow, ShippingStore } from '../src/lib/shipping-store'
import { createFakeShippo, ShippoError, type ShippoClient } from '../src/lib/shippo'

const PDF = new TextEncoder().encode('%PDF-1.4 fake label')
const SHIP_FROM: AddressRow = { id: 'adr_1', shop_id: 'shp_1', kind: 'ship_from', name: 'Clay & Co', line1: '1 Main St', line2: '', city: 'Austin', state: 'TX', zip: '78701', phone: '', is_home_address: false, home_ack_at: null, shippo_address_id: null, validated_at: null }
const PRESET: PresetRow = { id: 'pkg_1', shop_id: 'shp_1', name: 'Mug box', length_tenths_in: 100, width_tenths_in: 80, height_tenths_in: 40, weight_oz: 12 }

function setup(opts: { shippo?: ShippoClient | null; fake?: ReturnType<typeof createFakeShippo>; order?: Partial<LabelOrderRow>; noShipFrom?: boolean; clock?: { t: number } } = {}) {
  const fake = opts.fake ?? createFakeShippo({ rates: [
    { rateId: 'rate_ups', carrier: 'UPS', serviceToken: 'ups_ground', serviceName: 'Ground', amountCents: 1210, estimatedDays: 3 },
    { rateId: 'rate_usps', carrier: 'USPS', serviceToken: 'usps_ground_advantage', serviceName: 'Ground Advantage', amountCents: 545, estimatedDays: 4 },
  ] })
  const clock = opts.clock ?? { t: Date.parse('2026-12-20T15:00:00Z') }
  const orders: LabelOrderRow[] = [
    { id: 'vo_1', order_id: 'ord_1', shop_id: 'shp_1', status: 'awaiting_shipment', delivery: 'ship', payout_cents: 1550, label_cost_cents: 0, shipping_cents: 600, payment_status: 'paid',
      address: { line1: '9 Elm St', line2: '', city: 'Richmond', state: 'VA', zip: '23219' }, contact: { fullName: 'Avery Buyer', phone: '' }, has_transfer: false, ...opts.order },
    { id: 'vo_other', order_id: 'ord_2', shop_id: 'shp_2', status: 'awaiting_shipment', delivery: 'ship', payout_cents: 1000, label_cost_cents: 0, shipping_cents: 500, payment_status: 'paid',
      address: { line1: '1 X St', city: 'Austin', state: 'TX', zip: '78701' }, contact: { fullName: 'B' }, has_transfer: false },
  ]
  const quotes: RateQuoteRow[] = [], shipments: ShipmentRow[] = [], audits: string[] = [], logs: any[] = []
  let seq = 0, locks = 0
  const sqlError = (code: string) => Object.assign(new Error(`${code}: refused`), { errno: '23514' })
  const mem: ShippingStore = {
    async addresses(shopId) { return opts.noShipFrom ? [] : [SHIP_FROM].filter((a) => a.shop_id === shopId) },
    async saveAddress() { throw new Error('unused') }, async deleteAddress() { return false },
    async presets(shopId) { return [PRESET].filter((p) => p.shop_id === shopId) },
    async createPreset() { throw new Error('unused') }, async updatePreset() { return null }, async deletePreset() { return false },
    async mergeShopShipping() { return {} },
    async freshQuotes() { return [] },
    async saveQuotes(rows) { quotes.push(...rows.map((r) => ({ ...r, consumed_by_vendor_order_id: null }))) },
    async quotesByIds(ids) { return quotes.filter((q) => ids.includes(q.id)) },
    async rateContext() { return { shipFrom: null, preset: null, weights: {} } },
    async labelOrder(shopId, id) { const o = orders.find((x) => x.id === id && x.shop_id === shopId); return o ? { ...o } : null },
    async activeShipment(id) { return shipments.find((s) => s.vendor_order_id === id && s.status !== 'voided') ?? null },
    async shipment(shopId, id) { return shipments.find((s) => s.id === id && s.shop_id === shopId) ?? null },
    async activeShipments(shopId, ids) { return shipments.filter((s) => s.shop_id === shopId && ids.includes(s.vendor_order_id) && s.status !== 'voided') },
    async withLabelLock(_id, fn) { locks++; return fn(mem) },
    async recordLabel(p) {
      const o = orders.find((x) => x.id === p.vendorOrderId)!
      const same = shipments.find((s) => s.shippo_transaction_id === p.transactionId); if (same) return same.id
      if (o.has_transfer) throw sqlError('VBX_TRANSFER_EXISTS')
      if (p.labelCostCents > o.payout_cents - o.label_cost_cents) throw sqlError('VBX_LABEL_EXCEEDS_PAYOUT')
      shipments.push({ id: p.shipmentId, vendor_order_id: o.id, shop_id: p.shopId, status: 'label_purchased', carrier_status: '', carrier: p.carrier, service_token: p.serviceToken, service_name: p.serviceName,
        tracking_number: p.trackingNumber, tracking_url: p.trackingUrl, shippo_transaction_id: p.transactionId, shippo_rate_id: p.rateId, label_cost_cents: p.labelCostCents, parcel: p.parcel,
        purchased_by: p.actor, voided_at: null, last_tracking_check_at: null, created_at: new Date(clock.t), updated_at: new Date(clock.t) })
      o.label_cost_cents += p.labelCostCents
      return p.shipmentId
    },
    async requestVoid(id) {
      const s = shipments.find((x) => x.id === id)!, o = orders.find((x) => x.id === s.vendor_order_id)!
      if (o.has_transfer) throw sqlError('VBX_TRANSFER_EXISTS')
      if (s.status !== 'label_purchased') throw sqlError('VBX_LABEL_NOT_VOIDABLE')
      s.status = 'void_requested'; return s.status
    },
    async settleVoid(id, refunded) {
      const s = shipments.find((x) => x.id === id)!, o = orders.find((x) => x.id === s.vendor_order_id)!
      if (!refunded) { s.status = 'label_purchased'; return s.status }
      s.status = 'voided'; s.voided_at = new Date(clock.t); o.label_cost_cents -= s.label_cost_cents; return s.status
    },
  }
  const pdfCalls: string[] = []
  const deps: LabelDeps = {
    store: mem,
    async requireSellerShop(ctx) {
      const u = ctx.req.headers.get('x-test-user') || ''
      const shop = u === 'usr_s' ? { id: 'shp_1', shipping: {} } : u === 'usr_o' ? { id: 'shp_2', shipping: {} } : null
      if (!shop) throw new ApiError(401, 'UNAUTHENTICATED', 'x')
      return { shop, user: { id: u, email: u + '@example.test' } }
    },
    shippo: opts.shippo === undefined ? fake.client : opts.shippo,
    audit: async (_a, action) => { audits.push(action) }, log: (e) => { logs.push(e) },
    newId: (p) => `${p}_${++seq}`, now: () => new Date(clock.t),
    async fetchPdf(url) { pdfCalls.push(url); return PDF },
  }
  const r = new Router(); labelRoutes(r, deps)
  async function call(method: string, path: string, u = 'usr_s', body: any = {}) {
    const url = new URL('http://api.test' + path)
    const m = r.match(method, url.pathname)
    if (!m || m === 'method') return { status: 404, body: null as any, raw: null as any }
    const ctx = { req: new Request(url, { method, headers: { 'x-test-user': u } }), url, params: m.params, query: url.searchParams, body, ip: '127.0.0.1', cookies: {}, setCookie: [] } as Ctx
    try { const out = await m.handler(ctx) as any; return { status: 200, body: { data: out }, raw: out } }
    catch (e) { if (e instanceof ApiError) return { status: e.status, body: { error: { code: e.code, details: e.details } }, raw: null }; throw e }
  }
  return { call, fake, orders, quotes, shipments, audits, logs, pdfCalls, clock, locks: () => locks }
}
const rates = (t: ReturnType<typeof setup>, body: any = { parcelPresetId: 'pkg_1' }) => t.call('POST', '/api/seller/orders/vo_1/label-rates', 'usr_s', body)

describe('label rates', () => {
  test('rates are stored server-side; the answer shows the payout after each label and never a Shippo id', async () => {
    const t = setup()
    const r = await rates(t)
    expect(r.status).toBe(200)
    expect(r.body.data).toMatchObject({ buyerPaidShippingCents: 600, payoutCents: 1550, labelCostCents: 0, availableCents: 1550 })
    expect(r.body.data.rates.map((x: any) => [x.carrier, x.amountCents, x.payoutAfterLabelCents, x.affordable])).toEqual([['UPS', 1210, 340, true], ['USPS', 545, 1005, true]])
    expect(JSON.stringify(r.body.data)).not.toContain('rate_ups')
    expect(t.quotes).toHaveLength(2)
    expect(t.fake.calls).toEqual(['rates'])
  })
  test('a typed package size is validated', async () => {
    const t = setup()
    const r = await rates(t, { parcel: { lengthTenthsIn: 0, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 12 } })
    expect([r.status, r.body.error.details[0].field]).toEqual([422, 'parcel.lengthTenthsIn'])
    expect((await rates(t, { parcelPresetId: 'nope' })).status).toBe(422)
    expect((await rates(t, { parcel: { lengthTenthsIn: 120, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 20 } })).status).toBe(200)
  })
  test('refused for another shop’s order, pickup, unpaid, transferred, or without a ship-from address or Shippo', async () => {
    expect((await setup().call('POST', '/api/seller/orders/vo_other/label-rates', 'usr_s', { parcelPresetId: 'pkg_1' })).status).toBe(404)
    expect((await rates(setup({ order: { delivery: 'pickup' } }))).body.error.code).toBe('ORDER_NOT_AWAITING_SHIPMENT')
    expect((await rates(setup({ order: { status: 'shipped' } }))).body.error.code).toBe('ORDER_NOT_AWAITING_SHIPMENT')
    expect((await rates(setup({ order: { payment_status: 'requires_payment' } }))).body.error.code).toBe('PAYMENT_NOT_CONFIRMED')
    expect((await rates(setup({ order: { has_transfer: true } }))).body.error.code).toBe('PAYOUT_ALREADY_SENT')
    expect((await rates(setup({ noShipFrom: true }))).body.error.code).toBe('SHIP_FROM_REQUIRED')
    const off = await rates(setup({ shippo: null }))
    expect([off.status, off.body.error.code]).toEqual([503, 'SHIPPING_UNAVAILABLE'])
  })
  test('a Shippo failure is a 502 and is logged', async () => {
    const t = setup({ fake: createFakeShippo({ fail: new ShippoError(503, 'UPSTREAM') }) })
    const r = await rates(t)
    expect([r.status, r.body.error.code]).toEqual([502, 'SHIPPING_PROVIDER_ERROR'])
    expect(t.logs[0].vendorOrderId).toBe('vo_1')
  })
})

describe('buying a label', () => {
  test('buys at the stored rate, records the cost against the payout and returns the seller DTO', async () => {
    const t = setup()
    const { body } = await rates(t)
    const usps = body.data.rates.find((x: any) => x.carrier === 'USPS')
    const r = await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: usps.rateId, parcelPresetId: 'pkg_1', amountCents: 1 })
    expect(r.status).toBe(200)
    expect(r.body.data).toMatchObject({ status: 'label_purchased', carrier: 'USPS', service: 'Ground Advantage', labelCostCents: 545, voidedAt: null })
    expect(r.body.data.trackingNumber).toMatch(/^9400/)
    expect(t.orders[0]!.label_cost_cents).toBe(545) // the stored amount, never the client's
    expect(t.shipments[0]!.shippo_rate_id).toBe('rate_usps')
    expect(t.locks()).toBe(1)
    expect(t.audits).toContain('Shipping label bought for vo_1')
    expect(JSON.stringify(r.body.data)).not.toMatch(/txn_|labels\.invalid/)
  })
  test('a second label needs the first voided', async () => {
    const t = setup()
    const q = (await rates(t)).body.data.rates[1]
    await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcelPresetId: 'pkg_1' })
    expect((await rates(t)).body.error.code).toBe('LABEL_EXISTS')
    expect((await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcelPresetId: 'pkg_1' })).body.error.code).toBe('LABEL_EXISTS')
  })
  test('an expired rate, a rate for another package size or another shop’s rate is LABEL_RATE_EXPIRED', async () => {
    const t = setup()
    const q = (await rates(t)).body.data.rates[1]
    expect((await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcel: { lengthTenthsIn: 100, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 13 } })).body.error.code).toBe('LABEL_RATE_EXPIRED')
    expect((await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: 'lr_unknown', parcelPresetId: 'pkg_1' })).body.error.code).toBe('LABEL_RATE_EXPIRED')
    t.clock.t += 21 * 60_000
    expect((await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcelPresetId: 'pkg_1' })).body.error.code).toBe('LABEL_RATE_EXPIRED')
    expect(t.fake.calls).not.toContain('buyLabel')
    expect((await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', {})).status).toBe(422)
  })
  test('a label dearer than what is left of the payout is refused before buying', async () => {
    const t = setup({ order: { payout_cents: 1000 } })
    const ups = (await rates(t)).body.data.rates[0]
    expect(ups).toMatchObject({ carrier: 'UPS', affordable: false })
    const r = await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: ups.rateId, parcelPresetId: 'pkg_1' })
    expect([r.status, r.body.error.code]).toEqual([409, 'LABEL_EXCEEDS_PAYOUT'])
    expect(t.fake.calls).not.toContain('buyLabel')
  })
  test('an order whose payout is already queued is refused before buying', async () => {
    const t = setup()
    const q = (await rates(t)).body.data.rates[1]
    t.orders[0]!.has_transfer = true
    expect((await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcelPresetId: 'pkg_1' })).body.error.code).toBe('PAYOUT_ALREADY_SENT')
    expect(t.fake.calls).not.toContain('buyLabel')
  })
  test('a label Shippo could not create is a 502 and nothing is recorded', async () => {
    const fake = createFakeShippo({ rates: [{ rateId: 'rate_usps', carrier: 'USPS', serviceToken: 'usps_ground_advantage', serviceName: 'Ground Advantage', amountCents: 545, estimatedDays: 4 }] })
    fake.client.buyLabel = async ({ rateId }) => ({ transactionId: 'txn_bad', status: 'error', trackingNumber: null, trackingUrl: null, labelUrl: null, rateId })
    const t = setup({ fake })
    const q = (await rates(t)).body.data.rates[0]
    const r = await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcelPresetId: 'pkg_1' })
    expect([r.status, r.body.error.code]).toEqual([502, 'LABEL_PURCHASE_FAILED'])
    expect(t.shipments).toHaveLength(0)
    expect(t.logs[0]).toMatchObject({ event: 'shippo_label_unrecorded', transactionId: 'txn_bad' })
  })
})

describe('race: DB refusal after purchase', () => {
  test('voids the sold label when recording fails', async () => {
    const t = setup()
    const q = (await rates(t)).body.data.rates[1]
    // Checks pass (no transfer yet), then the transfer appears before record_label_purchase runs.
    const buy = t.fake.client.buyLabel.bind(t.fake.client)
    t.fake.client.buyLabel = async (input) => { const l = await buy(input); t.orders[0]!.has_transfer = true; return l }
    const r = await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcelPresetId: 'pkg_1' })
    expect([r.status, r.body.error.code]).toEqual([409, 'PAYOUT_ALREADY_SENT'])
    expect(t.fake.calls).toEqual(['rates', 'buyLabel', 'voidLabel'])
    expect(t.shipments).toHaveLength(0)
  })
})

describe('printing and voiding', () => {
  async function bought(t: ReturnType<typeof setup>) {
    const q = (await rates(t)).body.data.rates[1]
    return (await t.call('POST', '/api/seller/orders/vo_1/labels', 'usr_s', { rateId: q.rateId, parcelPresetId: 'pkg_1' })).body.data
  }
  test('the PDF is streamed through the API with no-store, only for the owning shop', async () => {
    const t = setup()
    const s = await bought(t)
    // The fake's label URL is not an allowed host, like any URL Shippo should never send.
    const blocked = await t.call('GET', `/api/seller/shipments/${s.id}/label`)
    expect([blocked.status, blocked.body.error.code]).toEqual([502, 'SHIPPING_PROVIDER_ERROR'])
    t.fake.labels.forEach((l, k) => t.fake.labels.set(k, { ...l, labelUrl: 'https://deliver.goshippo.com/abc.pdf' }))
    const r = await t.call('GET', `/api/seller/shipments/${s.id}/label`)
    expect(r.raw).toBeInstanceOf(Response)
    expect(r.raw.headers.get('content-type')).toBe('application/pdf')
    expect(r.raw.headers.get('cache-control')).toBe('no-store')
    expect(new TextDecoder().decode(await r.raw.arrayBuffer())).toStartWith('%PDF')
    expect(t.pdfCalls).toEqual(['https://deliver.goshippo.com/abc.pdf'])
    expect((await t.call('GET', `/api/seller/shipments/${s.id}/label`, 'usr_o')).status).toBe(404)
  })
  test('label hosts: https Shippo or S3 only', () => {
    expect(labelUrlAllowed('https://deliver.goshippo.com/x.pdf')).toBe(true)
    expect(labelUrlAllowed('https://shippo-delivery-east.s3.amazonaws.com/x.pdf?sig=1')).toBe(true)
    expect(labelUrlAllowed('http://deliver.goshippo.com/x.pdf')).toBe(false)
    expect(labelUrlAllowed('https://goshippo.com.evil.test/x.pdf')).toBe(false)
    expect(labelUrlAllowed('https://user:pw@deliver.goshippo.com/x.pdf')).toBe(false)
    expect(labelUrlAllowed('https://169.254.169.254/latest')).toBe(false)
    expect(labelUrlAllowed(null)).toBe(false)
  })
  test('a void that Shippo queues stays void_requested; success gives the cost back; error restores the label', async () => {
    const t = setup()
    const s = await bought(t)
    const queued = await t.call('POST', `/api/seller/shipments/${s.id}/void`)
    expect(queued.body.data.status).toBe('void_requested')
    expect(t.orders[0]!.label_cost_cents).toBe(545)
    expect((await t.call('GET', `/api/seller/shipments/${s.id}/label`)).body.error.code).toBe('LABEL_VOIDED')
    expect((await t.call('POST', `/api/seller/shipments/${s.id}/void`)).body.error.code).toBe('LABEL_NOT_VOIDABLE')

    const ok = setup(); const s2 = await bought(ok)
    ok.fake.client.voidLabel = async () => ({ refundId: 'rf_1', status: 'success' })
    const voided = await ok.call('POST', `/api/seller/shipments/${s2.id}/void`)
    expect(voided.body.data).toMatchObject({ status: 'voided' })
    expect(voided.body.data.voidedAt).not.toBeNull()
    expect(ok.orders[0]!.label_cost_cents).toBe(0)
    expect((await rates(ok)).status).toBe(200) // a new label can be bought

    const no = setup(); const s3 = await bought(no)
    no.fake.client.voidLabel = async () => ({ refundId: 'rf_2', status: 'error' })
    const refused = await no.call('POST', `/api/seller/shipments/${s3.id}/void`)
    expect([refused.status, refused.body.error.code]).toEqual([409, 'LABEL_VOID_REFUSED'])
    expect(no.shipments[0]!.status).toBe('label_purchased')
    expect(no.orders[0]!.label_cost_cents).toBe(545)
  })
  test('void is refused once the payout is queued; Shippo unreachable keeps the request for reconciliation', async () => {
    const t = setup(); const s = await bought(t)
    t.orders[0]!.has_transfer = true
    expect((await t.call('POST', `/api/seller/shipments/${s.id}/void`)).body.error.code).toBe('PAYOUT_ALREADY_SENT')
    const u = setup(); const s2 = await bought(u)
    u.fake.client.voidLabel = async () => { throw new ShippoError(0, 'TIMEOUT') }
    const r = await u.call('POST', `/api/seller/shipments/${s2.id}/void`)
    expect(r.body.data.status).toBe('void_requested')
    expect(u.logs.at(-1)).toMatchObject({ shipmentId: s2.id })
    expect((await u.call('POST', `/api/seller/shipments/${s2.id}/void`, 'usr_o')).status).toBe(404)
  })
})
