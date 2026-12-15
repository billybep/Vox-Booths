// Shipping labels with Shippo (migration 0022; docs/SHIPPO_INTEGRATION_PLAN.md §3 and §4; contract: docs/API_CONTRACT.md
// "Shipping labels"). A seller gets current rates for one of their vendor orders, buys a label, prints it through the
// API and can void an unused label.
//
// Money (rules 1, 2 and 4): VoxBooths' own Shippo account pays Shippo; the label cost is recorded on the vendor order
// (label_cost_cents) by record_label_purchase and the seller transfer sends payout_cents - label_cost_cents
// (lib/transfers.ts). The amount is always the one Shippo quoted, stored server-side as a rate quote; the client only
// sends that quote's id. A label is refused once a seller transfer exists or when it costs more than what is left of
// the payout. Labels are bought one at a time per vendor order (an advisory lock), and a label Shippo sold that the
// database then refuses is voided again at once.
//
// The shop is always the signed-in seller's own (rule 8). The buyer's address goes only to Shippo. The label PDF is
// streamed through the API so its Shippo URL is never exposed.
import { createHash } from 'node:crypto'
import { Router, fail, invalid, notFound, type Ctx } from '../lib/http'
import { toShippoAddress, type LabelOrderRow, type PresetInput, type ShipmentRow } from '../lib/shipping-store'
import { ShippoError, type Parcel } from '../lib/shippo'
import { RATE_QUOTE_TTL_MS } from '../lib/live-rates'
import { presetErrors, read, write, type ShippingDeps } from './shipping'

export interface LabelDeps extends ShippingDeps {
  /** Downloads a label PDF from Shippo's label storage (only allowed hosts; see labelUrlAllowed). */
  fetchPdf(url: string): Promise<Uint8Array>
}

const MAX_LABEL_BYTES = 5 * 1024 * 1024
/** Shippo serves label files from its own domain or its S3 buckets (verify against the account's first test label). */
export const labelUrlAllowed = (raw: string | null) => {
  try {
    const u = new URL(String(raw))
    const h = u.hostname.toLowerCase()
    return u.protocol === 'https:' && !u.username && !u.password && (h === 'goshippo.com' || h.endsWith('.goshippo.com') || h.endsWith('.amazonaws.com'))
  } catch { return false }
}

let cached: Promise<LabelDeps> | null = null
const realDeps = (): Promise<LabelDeps> => (cached ??= (async () => {
  const [{ sql, uid, audit }, auth, { createShippingStore }, shippo] = await Promise.all([import('../lib/db'), import('../lib/auth'), import('../lib/shipping-store'), import('../lib/shippo')])
  const config = shippo.readShippo()
  return {
    store: createShippingStore(sql as any),
    async requireSellerShop(ctx, access) { const { shop, user } = await auth.requireSeller(ctx, access as any); return { shop: shop as any, user: user as any } },
    shippo: config ? shippo.createShippoClient(config) : null,
    audit: async (actor, action) => { await audit(actor, action) },
    log: (entry) => console.error(JSON.stringify(entry)),
    newId: uid, now: () => new Date(),
    async fetchPdf(url) {
      if (!labelUrlAllowed(url)) throw new ShippoError(502, 'BAD_LABEL_URL')
      let res: Response
      try { res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) }) } catch { throw new ShippoError(0, 'LABEL_DOWNLOAD') }
      if (!res.ok || Number(res.headers.get('content-length') || 0) > MAX_LABEL_BYTES) throw new ShippoError(res.status || 502, 'LABEL_DOWNLOAD')
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length > MAX_LABEL_BYTES) throw new ShippoError(502, 'LABEL_DOWNLOAD')
      return bytes
    },
  }
})())

const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 // %PDF

/** The seller's view of a label. No Shippo ids, no label URL, no addresses. */
export const shipmentDto = (s: ShipmentRow | null | undefined) => s ? {
  id: s.id, status: s.status, carrier: s.carrier, service: s.service_name || s.service_token, trackingNumber: s.tracking_number,
  trackingUrl: s.tracking_url || null, labelCostCents: s.label_cost_cents, purchasedAt: new Date(s.created_at).toISOString(),
  voidedAt: s.voided_at ? new Date(s.voided_at).toISOString() : null,
} : null

const DB_ERRORS: [RegExp, number, string, string][] = [
  [/VBX_LABEL_EXCEEDS_PAYOUT/, 409, 'LABEL_EXCEEDS_PAYOUT', 'This label costs more than what is left of your payout for this order.'],
  [/VBX_TRANSFER_EXISTS/, 409, 'PAYOUT_ALREADY_SENT', 'The payout for this order has already been queued, so labels can no longer be bought or voided here. Contact VoxBooths support.'],
  [/VBX_ORDER_NOT_AWAITING_SHIPMENT/, 409, 'ORDER_NOT_AWAITING_SHIPMENT', 'Labels can be bought only for orders that are waiting to ship.'],
  [/VBX_PAYMENT_NOT_CONFIRMED/, 409, 'PAYMENT_NOT_CONFIRMED', 'The buyer’s payment is not confirmed yet.'],
  [/VBX_LABEL_NOT_VOIDABLE/, 409, 'LABEL_NOT_VOIDABLE', 'This label can no longer be voided.'],
  [/VBX_NOT_YOURS/, 403, 'FORBIDDEN', 'Only the shop owner can buy or void labels.'],
  [/shipments_one_active_label_idx/, 409, 'LABEL_EXISTS', 'This order already has a label. Void it first to buy another.'],
]
function dbFail(e: unknown): void {
  const m = String((e as any)?.message ?? '')
  for (const [re, status, code, message] of DB_ERRORS) if (re.test(m)) fail(status, code, message)
}

function orderChecks(o: LabelOrderRow | null): asserts o is LabelOrderRow {
  if (!o) throw notFound('Order')
  if (o.delivery !== 'ship' || o.status !== 'awaiting_shipment') fail(409, 'ORDER_NOT_AWAITING_SHIPMENT', 'Labels can be bought only for orders that are waiting to ship.')
  if (o.payment_status !== 'paid') fail(409, 'PAYMENT_NOT_CONFIRMED', 'The buyer’s payment is not confirmed yet.')
  if (o.has_transfer) fail(409, 'PAYOUT_ALREADY_SENT', 'The payout for this order has already been queued, so labels can no longer be bought here. Contact VoxBooths support.')
  if (!o.address?.line1) fail(409, 'ORDER_NOT_AWAITING_SHIPMENT', 'This order has no shipping address.')
}

/** The package for the label: one of the shop's presets, or a size typed for this order. */
async function parcelFrom(d: LabelDeps, shopId: string, body: any): Promise<Parcel> {
  if (typeof body?.parcelPresetId === 'string') {
    const p = (await d.store.presets(shopId)).find((x) => x.id === body.parcelPresetId)
    if (!p) throw invalid([{ field: 'parcelPresetId', message: 'Choose one of your package sizes' }])
    return { lengthTenthsIn: p.length_tenths_in, widthTenthsIn: p.width_tenths_in, heightTenthsIn: p.height_tenths_in, weightOz: p.weight_oz }
  }
  const { details, value } = presetErrors({ ...(body?.parcel ?? {}), name: 'This order' })
  if (details.length) invalid(details.map((x) => ({ ...x, field: 'parcel.' + x.field })))
  const v = value as PresetInput
  return { lengthTenthsIn: v.length_tenths_in, widthTenthsIn: v.width_tenths_in, heightTenthsIn: v.height_tenths_in, weightOz: v.weight_oz }
}
/** Ties a label rate to its vendor order and package, so a rate can't be used for another order or size. */
const labelHash = (vendorOrderId: string, p: Parcel) =>
  createHash('sha256').update(JSON.stringify(['label', vendorOrderId, p.lengthTenthsIn, p.widthTenthsIn, p.heightTenthsIn, p.weightOz])).digest('hex')

const buyerAddress = (o: LabelOrderRow) => ({
  name: String(o.contact?.fullName || 'Customer').slice(0, 100), street1: String(o.address!.line1), street2: o.address!.line2 ? String(o.address!.line2) : undefined,
  city: String(o.address!.city || ''), state: String(o.address!.state || ''), zip: String(o.address!.zip || ''), country: 'US' as const,
  ...(o.contact?.phone ? { phone: String(o.contact.phone) } : {}),
})
const shippoFail = (d: LabelDeps, e: unknown, extra: Record<string, unknown>): never => {
  if (e instanceof ShippoError) { d.log({ ...e.toLog(), ...extra }); fail(502, 'SHIPPING_PROVIDER_ERROR', 'The shipping service didn’t answer. Please try again in a moment.') }
  throw e
}

export function labelRoutes(r: Router, injected?: LabelDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())
  async function seller(ctx: Ctx) {
    const d = await deps(), { shop, user } = await d.requireSellerShop(ctx, 'fulfillment')
    if (!d.shippo) fail(503, 'SHIPPING_UNAVAILABLE', 'Shipping labels aren’t switched on for the marketplace yet.')
    return { d, shop, user, shippo: d.shippo! }
  }

  // Current rates for one vendor order. Each is stored as a quote (20 minutes); the seller buys by its id.
  r.post('/api/seller/orders/:id/label-rates', async (ctx) => {
    const { d, shop, shippo } = await seller(ctx)
    const o = await write(() => d.store.labelOrder(shop.id, ctx.params.id!))
    orderChecks(o)
    if (await d.store.activeShipment(o.id)) fail(409, 'LABEL_EXISTS', 'This order already has a label. Void it first to buy another.')
    const parcel = await parcelFrom(d, shop.id, ctx.body)
    const addresses = await d.store.addresses(shop.id)
    const from = addresses.find((a) => a.kind === 'ship_from'), ret = addresses.find((a) => a.kind === 'return')
    if (!from) throw fail(409, 'SHIP_FROM_REQUIRED', 'Add your ship-from address in Shipping settings first.')
    let rates
    try {
      rates = await shippo.rates({ from: toShippoAddress(from), to: buyerAddress(o), parcel, metadata: `vo:${o.id}`, ...(ret ? { returnTo: toShippoAddress(ret) } : {}) })
    } catch (e) { return shippoFail(d, e, { vendorOrderId: o.id }) }
    const available = o.payout_cents - o.label_cost_cents
    const expires = new Date(d.now().getTime() + RATE_QUOTE_TTL_MS), hash = labelHash(o.id, parcel)
    const rows = rates.slice(0, 12).map((x) => ({
      id: d.newId('lr'), shop_id: shop.id, context_hash: hash, shippo_shipment_id: x.shipmentId, shippo_rate_id: x.rateId,
      carrier: x.carrier.slice(0, 40) || 'Carrier', service_token: x.serviceToken.slice(0, 80) || 'service', service_name: x.serviceName.slice(0, 120) || x.serviceToken.slice(0, 120) || 'Shipping',
      amount_cents: x.amountCents, estimated_days: x.estimatedDays != null && x.estimatedDays >= 0 && x.estimatedDays <= 60 ? x.estimatedDays : null, expires_at: expires,
    }))
    if (rows.length) await d.store.saveQuotes(rows)
    return {
      buyerPaidShippingCents: o.shipping_cents, payoutCents: o.payout_cents, labelCostCents: o.label_cost_cents, availableCents: available,
      rates: rows.map((q) => ({ rateId: q.id, carrier: q.carrier, service: q.service_name, amountCents: q.amount_cents, estimatedDays: q.estimated_days,
        expiresAt: expires.toISOString(), affordable: q.amount_cents <= available, payoutAfterLabelCents: available - q.amount_cents })),
    }
  })

  // Buys the label for a stored rate and records its cost against the payout.
  r.post('/api/seller/orders/:id/labels', async (ctx) => {
    const { d, shop, user, shippo } = await seller(ctx)
    const rateId = typeof ctx.body?.rateId === 'string' ? ctx.body.rateId : ''
    if (!rateId) invalid([{ field: 'rateId', message: 'Choose a rate' }])
    const parcel = await parcelFrom(d, shop.id, ctx.body)
    const id = await write(() => d.store.withLabelLock(ctx.params.id!, async (s) => {
      const o = await s.labelOrder(shop.id, ctx.params.id!)
      orderChecks(o)
      const active = await s.activeShipment(o.id)
      if (active) fail(409, 'LABEL_EXISTS', 'This order already has a label. Void it first to buy another.')
      const [q] = await s.quotesByIds([rateId])
      if (!q || q.shop_id !== shop.id || q.context_hash !== labelHash(o.id, parcel) || q.consumed_by_vendor_order_id || new Date(q.expires_at).getTime() <= d.now().getTime())
        fail(409, 'LABEL_RATE_EXPIRED', 'This rate has expired. Please get rates again.')
      if (q.amount_cents > o.payout_cents - o.label_cost_cents) fail(409, 'LABEL_EXCEEDS_PAYOUT', 'This label costs more than what is left of your payout for this order.')
      let label
      try { label = await shippo.buyLabel({ rateId: q.shippo_rate_id, metadata: `vo:${o.id}` }) } catch (e) { return shippoFail(d, e, { vendorOrderId: o.id }) }
      const voidAgain = async (why: string) => {
        d.log({ event: 'shippo_label_unrecorded', why, vendorOrderId: o.id, transactionId: label.transactionId })
        if (label.status === 'success') { try { await shippo.voidLabel(label.transactionId) } catch (e) { if (e instanceof ShippoError) d.log({ ...e.toLog(), vendorOrderId: o.id, transactionId: label.transactionId }) } }
      }
      if (label.status !== 'success' || !label.trackingNumber || !/^[A-Za-z0-9-]{4,64}$/.test(label.trackingNumber) || !/^[A-Za-z0-9_-]{1,64}$/.test(label.transactionId)) {
        await voidAgain('label_not_ready')
        fail(502, 'LABEL_PURCHASE_FAILED', 'The label couldn’t be created. You were not charged for it. Please try again or choose another service.')
      }
      try {
        return await s.recordLabel({
          vendorOrderId: o.id, shopId: shop.id, actor: user.id, shipmentId: d.newId('shpm'), carrier: q.carrier, serviceToken: q.service_token, serviceName: q.service_name,
          trackingNumber: label.trackingNumber!, trackingUrl: label.trackingUrl && label.trackingUrl.startsWith('https://') && label.trackingUrl.length <= 500 ? label.trackingUrl : '',
          transactionId: label.transactionId, rateId: q.shippo_rate_id, labelCostCents: q.amount_cents, parcel: { ...parcel },
        })
      } catch (e) {
        await voidAgain(String((e as any)?.message ?? '').split(':')[0] || 'db_error')
        dbFail(e); throw e
      }
    }))
    await d.audit(user.email, `Shipping label bought for ${ctx.params.id}`)
    return shipmentDto(await d.store.shipment(shop.id, id))
  })

  // The label PDF, streamed from Shippo so its URL never reaches the browser.
  r.get('/api/seller/shipments/:id/label', async (ctx) => {
    const { d, shop, shippo } = await seller(ctx)
    const s = await read(() => d.store.shipment(shop.id, ctx.params.id!), null)
    if (!s) throw notFound('Label')
    if (s.status === 'voided' || s.status === 'void_requested') fail(409, 'LABEL_VOIDED', 'This label was voided and can’t be printed.')
    let bytes: Uint8Array
    try {
      const label = await shippo.label(s.shippo_transaction_id)
      if (!labelUrlAllowed(label.labelUrl)) throw new ShippoError(502, 'BAD_LABEL_URL')
      bytes = await d.fetchPdf(label.labelUrl!)
      if (!isPdf(bytes)) throw new ShippoError(502, 'BAD_LABEL_FILE')
    } catch (e) { return shippoFail(d, e, { shipmentId: s.id }) }
    return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), { headers: {
      'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="label-${s.id}.pdf"`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    } })
  })

  // Voids an unused label. Shippo usually answers at once; otherwise the label stays void_requested until Shippo's
  // answer arrives (tracking webhook processor and reconciliation job).
  r.post('/api/seller/shipments/:id/void', async (ctx) => {
    const { d, shop, user, shippo } = await seller(ctx)
    const s = await read(() => d.store.shipment(shop.id, ctx.params.id!), null)
    if (!s) throw notFound('Label')
    try { await d.store.requestVoid(s.id, shop.id, user.id) } catch (e) { dbFail(e); throw e }
    await d.audit(user.email, `Shipping label void requested for ${s.vendor_order_id}`)
    let refund
    try { refund = await shippo.voidLabel(s.shippo_transaction_id) } catch (e) {
      if (!(e instanceof ShippoError)) throw e
      d.log({ ...e.toLog(), shipmentId: s.id })
      return shipmentDto(await d.store.shipment(shop.id, s.id)) // stays void_requested; reconciliation asks Shippo again
    }
    if (refund.status === 'success' || refund.status === 'error') {
      try { await d.store.settleVoid(s.id, refund.status === 'success', 'seller') } catch (e) { dbFail(e); throw e }
      if (refund.status === 'error') fail(409, 'LABEL_VOID_REFUSED', 'The carrier refused to void this label. It may already have been scanned.')
    }
    return shipmentDto(await d.store.shipment(shop.id, s.id))
  })
}
