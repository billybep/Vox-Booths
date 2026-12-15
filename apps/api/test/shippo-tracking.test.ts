// Shippo tracking (lib/shippo-tracking.ts) and its webhook (routes/shippo-webhook.ts), offline: an in-memory store that
// mirrors the 0022 functions and the fake Shippo client. The SQL is exercised by shipping.integration.ts.
import { describe, expect, test } from 'bun:test'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { carrierToken, processShippoEvents, reconcileShipments, webhookTarget, MAX_EVENT_ATTEMPTS, type TrackingDeps, type TrackingStore, type WebhookEventRow } from '../src/lib/shippo-tracking'
import { shippoWebhookRoutes, tokenMatches } from '../src/routes/shippo-webhook'
import { adminShipmentRoutes, type AdminShipmentRow, type AdminShipmentStore } from '../src/routes/admin-shipments'
import { createFakeShippo, ShippoError, type TrackingStatus } from '../src/lib/shippo'
import type { ShipmentRow } from '../src/lib/shipping-store'

const TOKEN = ['wh', 'fixture', 'token', 'abcdefghijklmnopqrstu'].join('_')

function world(opts: { trackStatus?: TrackingStatus; labelStatus?: any } = {}) {
  const fake = createFakeShippo()
  let trackStatus: TrackingStatus = opts.trackStatus ?? 'transit'
  fake.client.track = async (carrier, trackingNumber) => { fake.calls.push(`track:${carrier}:${trackingNumber}`); return { carrier, trackingNumber, status: trackStatus, statusDate: null, eta: null } }
  fake.client.label = async (txn) => { fake.calls.push('label'); return { transactionId: txn, status: opts.labelStatus ?? 'refunded', trackingNumber: '94001', trackingUrl: null, labelUrl: null, rateId: null } }
  const now = new Date('2026-12-20T15:00:00Z')
  const shipment = (id: string, over: Partial<ShipmentRow> = {}): ShipmentRow => ({ id, vendor_order_id: 'vo_' + id, shop_id: 'shp_1', status: 'label_purchased', carrier_status: '', carrier: 'USPS', service_token: 'usps_ground_advantage', service_name: 'Ground Advantage',
    tracking_number: '9400' + id.replace(/\D/g, '').padEnd(4, '1'), tracking_url: '', shippo_transaction_id: 'txn_' + id, shippo_rate_id: 'rate_1', label_cost_cents: 545, parcel: {}, purchased_by: 'usr_s',
    voided_at: null, last_tracking_check_at: null, created_at: new Date(now.getTime() - 86_400_000), updated_at: now, ...over })
  const shipments: ShipmentRow[] = [], vendor: Record<string, string> = {}, events: (WebhookEventRow & { dedupe_key: string; outcome?: string })[] = []
  const add = (s: ShipmentRow, voStatus = 'awaiting_shipment') => { shipments.push(s); vendor[s.vendor_order_id] = voStatus; return s }
  const store: TrackingStore = {
    async insertEvent(e) { if (events.some((x) => x.dedupe_key === e.dedupe_key)) return false; events.push({ ...e, status: 'pending', attempts: 0 }); return true },
    async dueEvents(limit) { return events.filter((e) => ['pending', 'failed'].includes(e.status) && e.attempts < MAX_EVENT_ATTEMPTS).slice(0, limit).map((e) => ({ ...e })) },
    async claimEvent(id, attempts) { const e = events.find((x) => x.id === id)!; if (e.attempts !== attempts) return false; e.attempts++; return true },
    async finishEvent(id, status, outcome) { Object.assign(events.find((x) => x.id === id)!, { status, outcome }) },
    async shipmentsByTracking(carrier, tn) { return shipments.filter((s) => s.tracking_number === tn && carrierToken(s.carrier) === carrier) },
    async shipmentByTransaction(id) { return shipments.find((s) => s.shippo_transaction_id === id) ?? null },
    async dueForTracking(before, since, limit) { return shipments.filter((s) => ['label_purchased', 'in_transit', 'failure'].includes(s.status) && s.created_at > since && (!s.last_tracking_check_at || s.last_tracking_check_at < before)).slice(0, limit) },
    async pendingVoids(limit) { return shipments.filter((s) => s.status === 'void_requested').slice(0, limit) },
    async applyTracking(id, status) {
      const s = shipments.find((x) => x.id === id)!, before = vendor[s.vendor_order_id]!
      s.status = status; s.last_tracking_check_at = now
      if (['in_transit', 'delivered'].includes(status) && vendor[s.vendor_order_id] === 'awaiting_shipment') vendor[s.vendor_order_id] = 'shipped'
      if (status === 'delivered' && vendor[s.vendor_order_id] === 'shipped') vendor[s.vendor_order_id] = 'delivered'
      return { before, after: vendor[s.vendor_order_id]! }
    },
    async settleVoid(id, refunded) { const s = shipments.find((x) => x.id === id)!; s.status = refunded ? 'voided' : 'label_purchased'; return s.status },
    async touchTracking(id) { shipments.find((x) => x.id === id)!.last_tracking_check_at = now },
  }
  const shipped: string[] = [], delivered: string[] = [], logs: any[] = []
  let seq = 0
  const deps: TrackingDeps = { store, shippo: fake.client, async onShipped(id) { shipped.push(id) }, async onDelivered(id) { delivered.push(id) }, log: (e) => logs.push(e), newId: (p) => `${p}_${++seq}`, now: () => now }
  const r = new Router(); shippoWebhookRoutes(r, { token: TOKEN, store, newId: deps.newId, log: deps.log })
  async function hook(body: any, token: string | null = TOKEN) {
    const url = new URL('http://api.test/api/webhooks/shippo' + (token == null ? '' : `?token=${token}`))
    const m = r.match('POST', url.pathname)
    if (!m || m === 'method') throw new Error('route')
    const ctx = { req: new Request(url, { method: 'POST' }), url, params: m.params, query: url.searchParams, body, ip: '1.1.1.1', cookies: {}, setCookie: [] } as Ctx
    try { return { status: 200, data: await m.handler(ctx) as any } } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code }; throw e }
  }
  return { deps, store, fake, shipments, vendor, events, shipped, delivered, logs, add, shipment, hook, setTrack: (s: TrackingStatus) => { trackStatus = s } }
}
const trackBody = (tn: string, status = 'TRANSIT', date = '2026-12-20T10:00:00Z') => ({ event: 'track_updated', test: true, data: { carrier: 'usps', tracking_number: tn, tracking_status: { status, status_date: date }, address_to: { street1: 'never stored' } } })

describe('webhook', () => {
  test('a wrong or missing token is 401 and stores nothing', async () => {
    const w = world()
    expect((await w.hook(trackBody('94001111'), 'wrong')).status).toBe(401)
    expect((await w.hook(trackBody('94001111'), null)).status).toBe(401)
    expect(w.events).toHaveLength(0)
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true)
    expect(tokenMatches(TOKEN.slice(0, -1), TOKEN)).toBe(false)
  })
  test('without a configured token the route is 404', async () => {
    const r = new Router(); shippoWebhookRoutes(r, { token: null, store: world().store, newId: () => 'x', log: () => {} })
    const url = new URL('http://api.test/api/webhooks/shippo?token=' + TOKEN), m = r.match('POST', url.pathname) as any
    await expect(m.handler({ req: new Request(url, { method: 'POST' }), url, params: {}, query: url.searchParams, body: {} } as any)).rejects.toMatchObject({ status: 404 })
  })
  test('stores the event type and object id only, once per reported state', async () => {
    const w = world()
    expect((await w.hook(trackBody('94001111'))).data).toEqual({ received: true, stored: true })
    expect((await w.hook(trackBody('94001111'))).data).toEqual({ received: true, stored: false }) // Shippo retry
    expect((await w.hook(trackBody('94001111', 'DELIVERED', '2026-12-21T10:00:00Z'))).data.stored).toBe(true)
    expect(w.events.map((e) => [e.event_type, e.object_id])).toEqual([['track_updated', 'usps:94001111'], ['track_updated', 'usps:94001111']])
    expect(JSON.stringify(w.events)).not.toContain('never stored')
  })
  test('unknown events and malformed ids are acknowledged and not stored', async () => {
    const w = world()
    expect((await w.hook({ event: 'batch_created', data: {} })).data).toEqual({ received: true, stored: false })
    expect((await w.hook({ event: 'track_updated', data: { carrier: 'usps', tracking_number: '../../x' } })).data.stored).toBe(false)
    expect(webhookTarget({ event: 'transaction_updated', data: { object_id: 'txn_1', status: 'REFUNDED' } })?.objectId).toBe('txn_1')
    expect(w.events).toHaveLength(0)
  })
})

describe('processing events', () => {
  test('tracking from Shippo (not the body) ships, then delivers and queues the transfer once', async () => {
    const w = world()
    w.add(w.shipment('a1'))
    await w.hook(trackBody(w.shipments[0]!.tracking_number, 'DELIVERED')) // the body says delivered; Shippo says transit
    expect(await processShippoEvents(w.deps)).toEqual({ processed: 1, ignored: 0, failed: 0 })
    expect([w.shipments[0]!.status, w.vendor.vo_a1]).toEqual(['in_transit', 'shipped'])
    expect(w.fake.calls).toEqual(['track:usps:' + w.shipments[0]!.tracking_number])
    expect([w.shipped, w.delivered]).toEqual([['vo_a1'], []])
    w.setTrack('delivered')
    await w.hook(trackBody(w.shipments[0]!.tracking_number, 'DELIVERED', '2026-12-22T10:00:00Z'))
    await processShippoEvents(w.deps)
    expect([w.shipments[0]!.status, w.vendor.vo_a1, w.delivered]).toEqual(['delivered', 'delivered', ['vo_a1']])
    expect(w.shipped).toEqual(['vo_a1'])
  })
  test('a missed in-transit event: delivered straight away emails shipped and queues the transfer', async () => {
    const w = world({ trackStatus: 'delivered' })
    w.add(w.shipment('b1'))
    await w.hook(trackBody(w.shipments[0]!.tracking_number))
    await processShippoEvents(w.deps)
    expect([w.vendor.vo_b1, w.shipped, w.delivered]).toEqual(['delivered', ['vo_b1'], ['vo_b1']])
  })
  test('pre-transit only stamps the check; an unknown tracking number is ignored', async () => {
    const w = world({ trackStatus: 'pre_transit' })
    w.add(w.shipment('c1'))
    await w.hook(trackBody(w.shipments[0]!.tracking_number))
    await w.hook(trackBody('99999999'))
    expect(await processShippoEvents(w.deps)).toEqual({ processed: 1, ignored: 1, failed: 0 })
    expect([w.shipments[0]!.status, w.shipments[0]!.last_tracking_check_at]).toEqual(['label_purchased', new Date('2026-12-20T15:00:00Z')])
  })
  test('a Shippo failure marks the event failed and retries it, up to the limit', async () => {
    const w = world()
    w.add(w.shipment('d1'))
    w.fake.client.track = async () => { throw new ShippoError(503, 'UPSTREAM') }
    await w.hook(trackBody(w.shipments[0]!.tracking_number))
    for (let i = 0; i < MAX_EVENT_ATTEMPTS + 2; i++) await processShippoEvents(w.deps)
    expect(w.events[0]).toMatchObject({ status: 'failed', attempts: MAX_EVENT_ATTEMPTS, outcome: 'shippo_UPSTREAM' })
    expect(w.logs.filter((l) => l.event === 'shippo_event_failed')).toHaveLength(MAX_EVENT_ATTEMPTS)
  })
  test('a claimed event is not processed twice by concurrent workers', async () => {
    const w = world()
    w.add(w.shipment('e1'))
    await w.hook(trackBody(w.shipments[0]!.tracking_number))
    await Promise.all([processShippoEvents(w.deps), processShippoEvents(w.deps)])
    expect(w.fake.calls.filter((c) => c.startsWith('track:'))).toHaveLength(1)
  })
  test('a transaction event settles a pending void from Shippo’s answer', async () => {
    const w = world({ labelStatus: 'refunded' })
    w.add(w.shipment('f1', { status: 'void_requested' }))
    await w.hook({ event: 'transaction_updated', data: { object_id: 'txn_f1', status: 'REFUNDED' } })
    await processShippoEvents(w.deps)
    expect(w.shipments[0]!.status).toBe('voided')
    const r = world({ labelStatus: 'refund_rejected' })
    r.add(r.shipment('f2', { status: 'void_requested' }))
    await r.hook({ event: 'transaction_updated', data: { object_id: 'txn_f2' } })
    await processShippoEvents(r.deps)
    expect(r.shipments[0]!.status).toBe('label_purchased')
  })
})

describe('reconciliation', () => {
  test('re-tracks labels without a recent check, skips old and voided ones', async () => {
    const w = world()
    w.add(w.shipment('g1'))
    w.add(w.shipment('g2', { last_tracking_check_at: new Date('2026-12-20T14:00:00Z') })) // checked an hour ago
    w.add(w.shipment('g3', { created_at: new Date('2026-09-01T00:00:00Z') })) // older than 60 days
    w.add(w.shipment('g4', { status: 'voided', voided_at: new Date() }))
    expect(await reconcileShipments(w.deps)).toEqual({ tracked: 1, voidsSettled: 0, failed: 0 })
    expect(w.vendor.vo_g1).toBe('shipped')
  })
  test('a void that never reached Shippo is sent again; one Shippo answered is settled', async () => {
    const w = world({ labelStatus: 'success' })
    w.add(w.shipment('h1', { status: 'void_requested' }))
    w.fake.labels.set('txn_h1', { transactionId: 'txn_h1', status: 'success', trackingNumber: '9400', trackingUrl: null, labelUrl: null, rateId: null })
    w.fake.client.voidLabel = async () => ({ refundId: 'rf', status: 'success' })
    expect((await reconcileShipments(w.deps)).voidsSettled).toBe(1)
    expect(w.shipments[0]!.status).toBe('voided')
  })
  test('failures are logged per shipment and do not stop the run', async () => {
    const w = world()
    w.add(w.shipment('i1')); w.add(w.shipment('i2'))
    let n = 0
    w.fake.client.track = async (carrier, trackingNumber) => { if (++n === 1) throw new ShippoError(0, 'TIMEOUT'); return { carrier, trackingNumber, status: 'transit', statusDate: null, eta: null } }
    expect(await reconcileShipments(w.deps)).toEqual({ tracked: 1, voidsSettled: 0, failed: 1 })
    expect(w.logs[0]).toMatchObject({ shipmentId: 'i1', shippoCode: 'TIMEOUT', stage: 'reconcile' })
  })
})

describe('admin shipments', () => {
  const row = (id: string, status: string): AdminShipmentRow => ({ id, vendor_order_id: 'vo_' + id, order_id: 'ord_' + id, shop_id: 'shp_1', shop_name: 'Clay Co', status, status_source: 'webhook',
    carrier_status: '', carrier: 'USPS', service_name: '', service_token: 'usps_ground_advantage', tracking_number: '9400' + id, tracking_url: '', label_cost_cents: 545,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', last_tracking_check_at: null })
  function admin(opts: { allowed?: boolean; missing?: boolean } = {}) {
    const calls: any[] = []
    const store: AdminShipmentStore = {
      async list(status, q, limit) { if (opts.missing) throw Object.assign(new Error('relation'), { errno: '42P01' }); calls.push({ status, q, limit }); return [row('a', 'in_transit'), row('b', 'failure')].filter((x) => !status || x.status === status) },
      async inbox() { return { pending: 2, failed: 1, gaveUp: 0 } },
    }
    const r = new Router(); adminShipmentRoutes(r, { store, async authorize() { if (opts.allowed === false) throw new ApiError(403, 'FORBIDDEN', 'no') } })
    return { calls, async get(qs = '') {
      const url = new URL('http://api.test/api/admin/shipments' + qs), m = r.match('GET', url.pathname) as any
      try { return { status: 200, data: await m.handler({ url, params: m.params, query: url.searchParams } as any) } } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code }; throw e }
    } }
  }
  test('lists shipments with the webhook backlog; filters by status', async () => {
    const a = admin()
    const all = await a.get()
    expect(all.data.available).toBe(true)
    expect(all.data.shipments.map((s: any) => s.id)).toEqual(['a', 'b'])
    expect(all.data.shipments[0]).toMatchObject({ orderId: 'ord_a', shop: { id: 'shp_1', name: 'Clay Co' }, service: 'usps_ground_advantage', trackingUrl: null, labelCostCents: 545, lastCheckedAt: null })
    expect(all.data.inbox).toEqual({ pending: 2, failed: 1, gaveUp: 0 })
    expect((await a.get('?status=failure&q=%20ord_b%20')).data.shipments.map((s: any) => s.id)).toEqual(['b'])
    expect(a.calls[1]).toEqual({ status: 'failure', q: 'ord_b', limit: 200 })
  })
  test('an unknown status is 422; staff without orders:read get 403', async () => {
    expect((await admin().get('?status=lost')).status).toBe(422)
    expect((await admin({ allowed: false }).get()).status).toBe(403)
  })
  test('before migration 0022 the list is empty and marked unavailable', async () => {
    expect((await admin({ missing: true }).get()).data).toEqual({ available: false, shipments: [], inbox: { pending: 0, failed: 0, gaveUp: 0 } })
  })
})
