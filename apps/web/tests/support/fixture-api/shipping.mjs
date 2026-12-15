// TEST FIXTURE ONLY: the seller shipping setup in the response shapes of apps/api/src/routes/shipping.ts (migration
// 0022). Shippo is OFF by default (available: false), like an API without SHIPPO_API_TOKEN; tests switch it on with
// setShipping({ available: true }). No Shippo service is contacted; every address "validates".
const ok = (data, meta = {}) => [200, { data, meta }]
const fail = (status, code, message, details) => [status, { error: { code, message, ...(details ? { details } : {}) } }]
const MAX = 10
let state
export function resetShipping() { state = { available: false, liveRates: false, defaultParcelPresetId: null, addresses: {}, presets: [], seq: 0, checkoutRates: {}, rateGeneration: 0, orderRateError: null, orderShipping: [], quoteBodies: [], labels: {}, labelRates: {}, voidResult: 'success', buyerShipments: {}, adminShipments: null } }
resetShipping()
/**
 * Test hook: { available, checkoutRates: { [shopId]: [{ carrier, service, amountCents, estimatedDays }] }, orderRateError }.
 * checkoutRates are the live rates a shop offers at checkout (only with a full street address, like the API);
 * orderRateError makes the next POST /api/orders with a chosen rate answer that 409 once (SHIPPING_RATE_EXPIRED or _CHANGED).
 */
export function setShipping(opts = {}) {
  if (opts.available !== undefined) state.available = !!opts.available
  if (opts.checkoutRates) state.checkoutRates = opts.checkoutRates
  if (opts.orderRateError !== undefined) state.orderRateError = opts.orderRateError
  if (opts.voidResult) state.voidResult = opts.voidResult
  if (opts.buyerShipments) state.buyerShipments = opts.buyerShipments
  if (opts.adminShipments !== undefined) state.adminShipments = opts.adminShipments
}

// ---- Shipping labels (apps/api/src/routes/labels.ts) ----
const LABEL_RATES = [{ carrier: 'USPS', service: 'Ground Advantage', amountCents: 545, estimatedDays: 4 }, { carrier: 'UPS', service: 'Ground', amountCents: 1210, estimatedDays: 3 }]
/** Label fields merged into GET /api/seller/orders. */
export function labelFields(vendorOrderId) {
  const l = state.labels[vendorOrderId]
  return { labelCostCents: l?.costCents || 0, shipment: l?.shipment && l.shipment.status !== 'voided' ? l.shipment : null }
}
/** findOrder(id) returns the signed-in seller's vendor order (with label fields) or null. */
export function handleLabels(method, url, body, user, findOrder) {
  const p = url.pathname
  let m
  if (!(m = p.match(/^\/api\/seller\/(orders\/([^/]+)\/(label-rates|labels)|shipments\/([^/]+)\/(label|void))$/))) return null
  if (!user) return fail(401, 'UNAUTHENTICATED', 'Please sign in to continue.')
  if (!state.available) return fail(503, 'SHIPPING_UNAVAILABLE', 'Shipping labels aren’t switched on for the marketplace yet.')
  if (m[2]) {
    const o = findOrder(decodeURIComponent(m[2]))
    if (!o) return fail(404, 'NOT_FOUND', 'Order not found')
    if (o.delivery !== 'ship' || o.status !== 'awaiting_shipment') return fail(409, 'ORDER_NOT_AWAITING_SHIPMENT', 'Labels can be bought only for orders that are waiting to ship.')
    if (o.shipment) return fail(409, 'LABEL_EXISTS', 'This order already has a label. Void it first to buy another.')
    if (!state.presets.some((x) => x.id === body.parcelPresetId)) return fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'parcelPresetId', message: 'Choose one of your package sizes' }])
    const available = o.payoutCents - (o.labelCostCents || 0)
    if (m[3] === 'label-rates' && method === 'POST') {
      const rates = LABEL_RATES.map((r) => { const rateId = `lr_fx_${++state.seq}`; state.labelRates[rateId] = { ...r, vendorOrderId: o.id, parcelPresetId: body.parcelPresetId }
        return { rateId, ...r, expiresAt: '2099-01-01T00:00:00.000Z', affordable: r.amountCents <= available, payoutAfterLabelCents: available - r.amountCents } })
      return ok({ buyerPaidShippingCents: o.shippingCents, payoutCents: o.payoutCents, labelCostCents: o.labelCostCents || 0, availableCents: available, rates })
    }
    if (m[3] === 'labels' && method === 'POST') {
      const r = state.labelRates[body.rateId]
      if (!r || r.vendorOrderId !== o.id || r.parcelPresetId !== body.parcelPresetId) return fail(409, 'LABEL_RATE_EXPIRED', 'This rate has expired. Please get rates again.')
      if (r.amountCents > available) return fail(409, 'LABEL_EXCEEDS_PAYOUT', 'This label costs more than what is left of your payout for this order.')
      const shipment = { id: `shpm_fx_${++state.seq}`, status: 'label_purchased', carrier: r.carrier, service: r.service, trackingNumber: `9400FX${state.seq}`, trackingUrl: null, labelCostCents: r.amountCents, purchasedAt: '2026-12-15T12:00:00.000Z', voidedAt: null }
      state.labels[o.id] = { costCents: (state.labels[o.id]?.costCents || 0) + r.amountCents, shipment }
      return ok(shipment)
    }
    return null
  }
  const entry = Object.entries(state.labels).find(([, l]) => l.shipment?.id === decodeURIComponent(m[4]))
  if (!entry || !findOrder(entry[0])) return fail(404, 'NOT_FOUND', 'Label not found')
  const [voId, l] = entry
  if (m[5] === 'label' && method === 'GET') {
    if (['void_requested', 'voided'].includes(l.shipment.status)) return fail(409, 'LABEL_VOIDED', 'This label was voided and can’t be printed.')
    return { pdf: true }
  }
  if (m[5] === 'void' && method === 'POST') {
    if (l.shipment.status !== 'label_purchased') return fail(409, 'LABEL_NOT_VOIDABLE', 'This label can no longer be voided.')
    if (state.voidResult === 'error') return fail(409, 'LABEL_VOID_REFUSED', 'The carrier refused to void this label. It may already have been scanned.')
    if (state.voidResult === 'queued') { l.shipment = { ...l.shipment, status: 'void_requested' }; return ok(l.shipment) }
    l.shipment = { ...l.shipment, status: 'voided', voidedAt: '2026-12-15T12:05:00.000Z' }; l.costCents -= l.shipment.labelCostCents
    state.labels[voId] = l
    return ok(l.shipment)
  }
  return null
}

// ---- Tracking (apps/api/src/routes/orders.ts loadOrder `shipment`; routes/admin-shipments.ts) ----
/** The buyer-facing shipment of a vendor order (set with setShipping({ buyerShipments: { [voId]: {...} } })), or null. */
export const buyerShipment = (vendorOrderId) => state.buyerShipments[vendorOrderId] || null
/** GET /api/admin/shipments?status=&q= for staff with orders:read. adminShipments: null means migration 0022 not applied. */
export function handleAdminShipments(method, url, user) {
  if (method !== 'GET' || url.pathname !== '/api/admin/shipments') return null
  if (!['super_admin', 'support'].includes(user?.staffRole)) return fail(403, 'FORBIDDEN', 'Your staff role cannot do this.')
  const status = url.searchParams.get('status') || '', q = (url.searchParams.get('q') || '').trim().toLowerCase()
  const known = ['label_purchased', 'in_transit', 'delivered', 'returned', 'failure', 'void_requested', 'voided']
  if (status && !known.includes(status)) return fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'status', message: `Use one of: ${known.join(', ')}.` }])
  if (!state.adminShipments) return ok({ available: false, shipments: [], inbox: { pending: 0, failed: 0, gaveUp: 0 } })
  const list = state.adminShipments.shipments.filter((x) => (!status || x.status === status) && (!q || [x.trackingNumber, x.orderId, x.vendorOrderId].some((v) => v.toLowerCase().includes(q))))
  return ok({ available: true, shipments: list, inbox: state.adminShipments.inbox })
}

/** Live checkout rates for one quote group, in the shape of apps/api/src/routes/orders.ts (lib/live-rates.ts). */
export function liveQuoteFor(g, body) {
  const d = body.destination || {}
  const offered = state.checkoutRates[g.shopId] || []
  const charged = g.delivery === 'ship' && g.flatRateCents > 0 && !(g.freeOverCents != null && g.subtotalCents >= g.freeOverCents)
  if (!offered.length || !charged || !str(d.line1) || !str(d.city) || !/^[A-Z]{2}$/.test(String(d.state || '')) || !/^\d{5}(-\d{4})?$/.test(str(d.zip))) {
    return { shippingOptions: [], selectedQuoteId: null, shippingMethod: g.delivery === 'pickup' ? 'pickup' : 'flat' }
  }
  const options = offered.map((o, i) => ({ quoteId: `rq_fx_${g.shopId}_${state.rateGeneration}_${i}`, carrier: o.carrier, service: o.service, amountCents: o.amountCents, estimatedDays: o.estimatedDays ?? null, expiresAt: '2099-01-01T00:00:00.000Z' }))
  const pick = options.find((o) => o.quoteId === body.shipping?.[g.shopId]?.quoteId) || options.reduce((a, b) => (b.amountCents < a.amountCents ? b : a))
  return { shippingOptions: options, selectedQuoteId: pick.quoteId, shippingMethod: 'live', shippingCents: pick.amountCents }
}

/** POST /api/orders: records the chosen rates; answers the configured 409 once and starts a new rate generation. */
export function orderRateCheck(body) {
  state.orderShipping.push(body.shipping || null)
  if (state.orderRateError && body.shipping && Object.keys(body.shipping).length) {
    const code = state.orderRateError; state.orderRateError = null; state.rateGeneration++
    const message = code === 'SHIPPING_RATE_EXPIRED' ? 'A shipping rate you chose has expired. Please review the new rates and place your order again.' : 'Shipping rates changed because your bag or address changed. Please review the new rates and place your order again.'
    return fail(409, code, message, Object.keys(body.shipping).map((field) => ({ field, message })))
  }
  return null
}
export const shippingState = () => state

const str = (v) => (typeof v === 'string' ? v.trim() : '')
function addressErrors(b, kind) {
  const d = [], state2 = str(b.state).toUpperCase()
  if (!str(b.name)) d.push({ field: 'name', message: 'Enter the name to print on labels' })
  if (!str(b.line1)) d.push({ field: 'line1', message: 'Enter the street address' })
  if (!str(b.city)) d.push({ field: 'city', message: 'Enter the city' })
  if (!/^[A-Z]{2}$/.test(state2)) d.push({ field: 'state', message: 'Enter the 2-letter state code' })
  if (!/^[0-9]{5}(-[0-9]{4})?$/.test(str(b.zip))) d.push({ field: 'zip', message: 'Enter a 5-digit ZIP code' })
  if (kind === 'return' && b.isHomeAddress === true && b.homeAddressAcknowledged !== true) d.push({ field: 'homeAddressAcknowledged', message: 'Confirm that buyers will see this address on the parcel' })
  return d
}
function presetErrors(b) {
  const d = []
  if (!str(b.name)) d.push({ field: 'name', message: 'Name this package size' })
  for (const k of ['lengthTenthsIn', 'widthTenthsIn', 'heightTenthsIn']) if (!Number.isInteger(b[k]) || b[k] < 1 || b[k] > 1200) d.push({ field: k, message: 'Enter a size between 0.1 and 120 inches' })
  if (!Number.isInteger(b.weightOz) || b.weightOz < 1 || b.weightOz > 2400) d.push({ field: 'weightOz', message: 'Enter a weight between 1 oz and 150 lb' })
  return d
}
function setup() {
  const ship = state.addresses.ship_from, missing = []
  const def = state.presets.some((p) => p.id === state.defaultParcelPresetId) ? state.defaultParcelPresetId : null
  if (!ship) missing.push('shipFrom')
  if (!state.presets.length) missing.push('parcelPreset')
  if (!def) missing.push('defaultParcelPreset')
  return { available: state.available, liveRates: state.available && state.liveRates && !missing.length, defaultParcelPresetId: def, shipFrom: ship || null, returnAddress: state.addresses.return || null, parcelPresets: state.presets, maxParcelPresets: MAX, missing }
}

/** user: the signed-in user (seller); body: the parsed JSON body. */
export function handleShipping(method, url, body, user) {
  const p = url.pathname
  if (!p.startsWith('/api/seller/shipping/')) return null
  if (!user) return fail(401, 'UNAUTHENTICATED', 'Please sign in to continue.')
  let m
  if (p === '/api/seller/shipping/setup' && method === 'GET') return ok(setup())
  if (!state.available) return fail(503, 'FEATURE_UNAVAILABLE', 'Shipping labels and live rates are not available yet. Please try again later.')
  if ((m = p.match(/^\/api\/seller\/shipping\/addresses\/(ship-from|return)$/))) {
    const kind = m[1] === 'ship-from' ? 'ship_from' : 'return'
    if (method === 'PUT') {
      const d = addressErrors(body || {}, kind); if (d.length) return fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', d)
      const a = { name: str(body.name), line1: str(body.line1), line2: str(body.line2), city: str(body.city), state: str(body.state).toUpperCase(), zip: str(body.zip), phone: str(body.phone), isHomeAddress: body.isHomeAddress === true, homeAddressAcknowledged: kind === 'return' && body.isHomeAddress === true, validated: true }
      state.addresses[kind] = a; return ok(a)
    }
    if (method === 'DELETE') {
      if (kind === 'ship_from' && state.liveRates) return fail(409, 'LIVE_RATES_ON', 'Turn live rates off before removing the ship-from address.')
      const removed = !!state.addresses[kind]; delete state.addresses[kind]; return ok({ removed })
    }
  }
  if (p === '/api/seller/shipping/presets' && method === 'POST') {
    const d = presetErrors(body || {}); if (d.length) return fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', d)
    if (state.presets.length >= MAX) return fail(409, 'TOO_MANY_PRESETS', `You can save up to ${MAX} package sizes.`)
    const row = { id: 'pkg_fx' + ++state.seq, name: str(body.name), lengthTenthsIn: body.lengthTenthsIn, widthTenthsIn: body.widthTenthsIn, heightTenthsIn: body.heightTenthsIn, weightOz: body.weightOz }
    if (!state.presets.length && !state.defaultParcelPresetId) state.defaultParcelPresetId = row.id
    state.presets.push(row); return ok(row)
  }
  if ((m = p.match(/^\/api\/seller\/shipping\/presets\/([^/]+)$/))) {
    const i = state.presets.findIndex((x) => x.id === decodeURIComponent(m[1]))
    if (i < 0) return fail(404, 'NOT_FOUND', 'Package size not found')
    if (method === 'PUT') { const d = presetErrors(body || {}); if (d.length) return fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', d); Object.assign(state.presets[i], { ...body, name: str(body.name) }); return ok(state.presets[i]) }
    if (method === 'DELETE') {
      if (state.presets[i].id === state.defaultParcelPresetId && state.liveRates) return fail(409, 'PRESET_IN_USE', 'This is the package size live rates use. Choose another default first.')
      if (state.presets[i].id === state.defaultParcelPresetId) state.defaultParcelPresetId = null
      state.presets.splice(i, 1); return ok({ removed: true })
    }
  }
  if (p === '/api/seller/shipping/live-rates' && method === 'PUT') {
    if (typeof body?.liveRates !== 'boolean') return fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'liveRates', message: 'Choose on or off' }])
    const def = body.defaultParcelPresetId === undefined ? state.defaultParcelPresetId : body.defaultParcelPresetId
    if (def && !state.presets.some((x) => x.id === def)) return fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'defaultParcelPresetId', message: 'Choose one of your package sizes' }])
    if (body.liveRates) {
      const d = []
      if (!state.addresses.ship_from) d.push({ field: 'shipFrom', message: 'Add the address you ship from' })
      if (!def) d.push({ field: 'defaultParcelPresetId', message: 'Choose a default package size' })
      if (d.length) return fail(409, 'LIVE_RATES_INCOMPLETE', 'Finish your shipping setup first.', d)
    }
    state.liveRates = body.liveRates; state.defaultParcelPresetId = def; return ok(setup())
  }
  return null
}
