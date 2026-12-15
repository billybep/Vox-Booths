// TEST FIXTURE ONLY: synthetic Marketplace Admin data (orders, refunds, reports, reviews, audit, settings) for the
// mock-backed frontend tests. Write rules mirror apps/api/src/routes/admin.ts at 95cfbf4. Never used by the app.
let state = null
const money = (c) => '$' + (c / 100).toFixed(2)
const shop = (id, slug, name, city, st) => ({ id, slug, name, city, state: st, logo: null })
const S = { blue: shop('shp_blueridge', 'blue-ridge-clayworks', 'Blue Ridge Clayworks', 'Asheville', 'NC'), loom: shop('shp_loom', 'loom-and-thread', 'Loom & Thread', 'Baltimore', 'MD'), shen: shop('shp_shenandoah', 'shenandoah-basket-co', 'Shenandoah Basket Co.', 'Harrisonburg', 'VA'), steel: shop('shp_steelcity', 'steel-city-metalworks', 'Steel City Metalworks', 'Pittsburgh', 'PA') }
const vo = (id, orderId, s, delivery, status, items, ship, tax, extra = {}) => {
  const subtotalCents = items.reduce((a, i) => a + i.lineCents, 0), fee = Math.round(subtotalCents * 0.05)
  return { id, orderId, shopId: s.id, shop: s, items, delivery, processingDays: [2, 4], subtotalCents, shippingCents: ship, taxCents: tax, platformFeeCents: fee, payoutCents: subtotalCents + ship - fee, status, carrier: null, tracking: null, history: [{ status: delivery === 'pickup' ? 'preparing_pickup' : 'awaiting_shipment', at: '2026-10-25T15:00:00Z' }], createdAt: '2026-10-25T15:00:00Z', reviewedProductIds: [], ...extra }
}
const item = (productId, title, quantity, unit, more = {}) => ({ productId, title, quantity, unitCents: unit, lineCents: unit * quantity, variant: null, ...more })
const order = (id, createdAt, buyer, address, payment, vos, refunds = []) => {
  const itemsCents = vos.reduce((a, v) => a + v.subtotalCents, 0), shippingCents = vos.reduce((a, v) => a + v.shippingCents, 0), taxCents = vos.reduce((a, v) => a + v.taxCents, 0)
  return { id, createdAt, buyerId: buyer.account ? 'usr_sample_' + id : null, email: buyer.email, contact: { fullName: buyer.name, email: buyer.email }, address, currency: 'USD', itemsCents, shippingCents, taxCents, totalCents: itemsCents + shippingCents + taxCents, payment, refunds, vendorOrders: vos }
}
const addr = (line1, city, st, zip) => ({ line1, line2: '', city, state: st, zip })
const stripePaid = (at) => ({ status: 'paid', provider: 'stripe', paidAt: at, intentId: 'pi_sample' })

function build(busy) {
  const now = Date.now(), ago = (h) => new Date(now - h * 36e5).toISOString()
  const orders = !busy ? [] : [
    order('ord_sample_5', ago(30), { name: 'Sample Buyer Four', email: 'sample.four@example.com', account: true }, addr('5 Example Ln', 'Charlotte', 'NC', '28202'), stripePaid(ago(30)), [
      vo('vo_sample_5a', 'ord_sample_5', S.blue, 'ship', 'shipped', [item('prd_002', 'Speckled Stoneware Mug, 14 oz', 2, 3400, { variant: 'Oatmeal' })], 600, 512, { carrier: 'USPS', tracking: '9400100000000000000055', history: [{ status: 'awaiting_shipment', at: ago(30) }, { status: 'shipped', at: ago(6) }] }),
      vo('vo_sample_5b', 'ord_sample_5', S.loom, 'ship', 'awaiting_shipment', [item('prd_013', 'Dip-Dyed Linen Scarf', 1, 3900, { personalization: 'Monogram: JB' })], 500, 293),
      vo('vo_sample_5c', 'ord_sample_5', S.shen, 'ship', 'delivered', [item('prd_020', 'Set of Four Woven Coasters', 2, 1800)], 0, 270, { carrier: 'UPS', tracking: '1Z999SAMPLE0001', history: [{ status: 'awaiting_shipment', at: ago(30) }, { status: 'shipped', at: ago(26) }, { status: 'delivered', at: ago(4) }] }),
    ], [{ id: 'rfd_sample_1', vendorOrderId: 'vo_sample_5c', amountCents: 1200, reason: 'Damaged in transit', at: ago(3) }]),
    order('ord_sample_1', '2026-10-30T15:00:00Z', { name: 'Sample Buyer', email: 'sample.buyer@example.com' }, addr('100 Example St', 'Richmond', 'VA', '23219'), stripePaid('2026-10-30T15:01:00Z'), [
      vo('vo_sample_1', 'ord_sample_1', S.blue, 'ship', 'awaiting_shipment', [item('prd_002', 'Speckled Stoneware Mug, 14 oz', 2, 3400, { variant: 'Oatmeal' })], 600, 0)]),
    order('ord_sample_2', '2026-10-28T15:00:00Z', { name: 'Sample Pickup Buyer', email: 'sample.pickup@example.com' }, { state: 'NC', zip: '28801' }, { status: 'paid', provider: 'none', paidAt: '2026-10-28T15:00:00Z' }, [
      vo('vo_sample_2', 'ord_sample_2', S.blue, 'pickup', 'ready_for_pickup', [item('prd_001', 'Tenmoku Glazed Tea Bowl', 1, 2800)], 0, 0)]),
    order('ord_sample_6', '2026-10-22T15:00:00Z', { name: 'Sample Buyer Five', email: 'sample.five@example.com', account: true }, addr('8 Example Ct', 'Pittsburgh', 'PA', '15201'), stripePaid('2026-10-22T15:01:00Z'), [
      vo('vo_sample_6', 'ord_sample_6', S.steel, 'ship', 'cancelled', [item('prd_028', 'Small Hammered Brass Earrings', 1, 2500)], 450, 179, { history: [{ status: 'awaiting_shipment', at: '2026-10-22T15:01:00Z' }, { status: 'cancelled', at: '2026-10-23T12:00:00Z' }] }),
    ], [{ id: 'rfd_sample_2', vendorOrderId: 'vo_sample_6', amountCents: 3129, reason: 'Cancelled by seller', at: '2026-10-23T12:00:00Z' }]),
    order('ord_sample_7', ago(2), { name: 'Sample Buyer Six', email: 'sample.six@example.com' }, addr('12 Example Way', 'Austin', 'TX', '78701'), { status: 'requires_payment', provider: 'stripe' }, [
      vo('vo_sample_7', 'ord_sample_7', S.loom, 'ship', 'awaiting_shipment', [item('prd_015', 'Natural Linen Zipper Pouch', 1, 2200)], 500, 223)]),
    order('ord_sample_8', '2026-10-18T15:00:00Z', { name: 'Sample Buyer Seven', email: 'sample.seven@example.com', account: true }, addr('3 Example Pl', 'Alexandria', 'VA', '22314'), { ...stripePaid('2026-10-18T15:01:00Z'), reconciliationRequired: true }, [
      vo('vo_sample_8', 'ord_sample_8', S.blue, 'ship', 'delivered', [item('prd_003', 'Matte Ceramic Bud Vase', 1, 4100)], 600, 282, { carrier: 'USPS', tracking: '9400100000000000000088' })]),
  ]
  const reports = !busy ? [] : [
    { id: 'rpt_sample_1', targetType: 'product', targetId: 'prd_028', target: 'Small Hammered Brass Earrings', reason: 'Misleading description', details: 'Sample report: the listing says solid brass but the photos look plated. Please check.', reporter: 'sample.buyer@example.com', status: 'open', note: '', at: ago(20) },
    { id: 'rpt_sample_2', targetType: 'shop', targetId: 'shp_indigooak', target: 'Indigo & Oak Dye Studio', reason: 'Seller not responding', details: 'Sample report: no reply to messages for two weeks.', reporter: 'sample.two@example.com', status: 'open', note: '', at: ago(50) },
    { id: 'rpt_sample_3', targetType: 'review', targetId: 'rvw_sample_2', target: 'Sample review text flagged for checking', reason: 'Inappropriate content', details: '', reporter: 'anonymous', status: 'open', note: '', at: ago(8) },
    { id: 'rpt_sample_4', targetType: 'product', targetId: 'prd_011', target: 'Reclaimed Barn Wood Bookends', reason: 'Not handmade', details: 'Sample report.', reporter: 'sample.three@example.com', status: 'resolved', note: 'Sample note: listing removed after review.', at: '2026-10-15T15:00:00Z' },
    { id: 'rpt_sample_5', targetType: 'product', targetId: 'prd_003', target: 'Matte Ceramic Bud Vase', reason: 'Prohibited item', details: '', reporter: 'anonymous', status: 'dismissed', note: '', at: '2026-10-12T15:00:00Z' },
  ]
  const reviews = !busy ? [] : [
    { id: 'rvw_sample_1', productId: 'prd_002', productTitle: 'Speckled Stoneware Mug, 14 oz', shopId: 'shp_blueridge', authorName: 'Sample Buyer', rating: 5, body: 'Sample review: lovely glaze and a comfortable handle.', reply: 'Sample reply: thank you!', createdAt: ago(100), status: 'published' },
    { id: 'rvw_sample_2', productId: 'prd_013', productTitle: 'Dip-Dyed Linen Scarf', shopId: 'shp_loom', authorName: 'Sample Buyer Two', rating: 1, body: 'Sample review text flagged for checking.', reply: null, createdAt: ago(9), status: 'published' },
    { id: 'rvw_sample_3', productId: 'prd_007', productTitle: 'Hand-carved Walnut Serving Bowl', shopId: 'shp_greenmtn', authorName: 'Sample Buyer Three', rating: 3, body: 'Sample review that was removed.', reply: null, createdAt: '2026-10-10T15:00:00Z', status: 'removed' },
  ]
  const T = [
    ['superadmin@example.com', 'Staff sign-in'], ['superadmin@example.com', 'Seller Blue Ridge Clayworks → approved'], ['moderator@example.com', 'Product Reclaimed Barn Wood Bookends → removed (Sample: misleading description)'],
    ['support@example.com', 'Refund $12.00 on vo_sample_5c: Damaged in transit'], ['system', 'Payout $71.25 for vo_sample_3 → tr_sample'], ['sample.buyer@example.com', 'Order ord_sample_1 placed (1 shops, $74.00)'],
    ['stripe', 'Order ord_sample_5 paid'], ['blue-ridge-clayworks@example.com', 'Order vo_sample_5a → shipped (USPS 9400100000000000000055)'], ['moderator@example.com', 'Report rpt_sample_4 (Reclaimed Barn Wood Bookends) → resolved'],
    ['moderator@example.com', 'Review rvw_sample_3 → removed'], ['support@example.com', 'User sample.two@example.com: status disabled'], ['superadmin@example.com', 'Staff added: support@example.com as Support'],
    ['superadmin@example.com', 'Category updated: Ceramics & Pottery'], ['superadmin@example.com', 'Settings updated: platformFeeRate, homeBanner'], ['superadmin@example.com', 'Shop Blue Ridge Clayworks featured=true'],
    ['loom-and-thread@example.com', 'Shipping settings updated'], ['green-mountain-woodshop@example.com', 'Verification submitted: Green Mountain Woodshop'], ['loom-and-thread@example.com', 'Product updated: Dip-Dyed Linen Scarf'],
    ['steel-city-metalworks@example.com', 'Seller application: Steel City Metalworks'],
  ]
  const audit = !busy ? [] : Array.from({ length: 140 }, (_, i) => { const [actor, action] = T[i % T.length]; return { id: String(1000 - i), at: ago(1 + i * 6.5), actor, action } })
  const settings = { platformFeeRate: 0.05, foundingQuota: 100, homeBanner: busy ? { enabled: true, title: 'Holiday Market is open', body: 'Gifts from makers near you', linkText: 'Shop gifts', linkUrl: '/products?tags=personalized' } : { enabled: false, title: '', body: '', linkText: '', linkUrl: '' },
    featuredShopIds: [], featuredProductIds: busy ? ['prd_003', 'prd_014', 'prd_011'] : [], fallbackTaxRates: { VA: 0.06, NC: 0.07 }, payoutHold: { enabled: false, days: 14 }, featuredSchedule: [] }
  return { orders, reports, reviews, audit, settings }
}

export const reset3b = (scenario) => { state = build(scenario === 'busy') }
export const openReports3b = () => state?.reports.filter((r) => r.status === 'open').length ?? 0
const v422 = (field, message) => [422, { error: { code: 'VALIDATION_ERROR', message: 'Please check the highlighted fields.', details: [{ field, message }] } }]
const log = (actor, action) => state.audit.unshift({ id: String(Number(state.audit[0]?.id || 1000) + 1), at: new Date().toISOString(), actor, action })
const ok = (data) => [200, { data, meta: {} }]

/** Returns [status, body] when the request is a Phase 3B admin call, else null. */
export function handle3b(method, url, raw, actor) {
  if (!state) reset3b('seed')
  const p = url.pathname, b = raw ? JSON.parse(raw) : {}
  if (method === 'GET' && p === '/api/admin/orders') { const q = (url.searchParams.get('q') || '').toLowerCase(); return ok(state.orders.filter((o) => !q || o.id.toLowerCase().includes(q) || o.email.toLowerCase().includes(q))) }
  if (method === 'GET' && p === '/api/admin/reports') return ok(state.reports)
  if (method === 'GET' && p === '/api/admin/reviews') return ok(state.reviews)
  if (method === 'GET' && p === '/api/admin/audit') return ok(state.audit)
  if (method === 'GET' && p === '/api/admin/settings') return ok(state.settings)
  let m
  if (method === 'POST' && (m = p.match(/^\/api\/admin\/orders\/([^/]+)\/refunds$/))) {
    const o = state.orders.find((x) => x.id === m[1]), v = o?.vendorOrders.find((x) => x.id === b.vendorOrderId)
    if (!v) return [404, { error: { code: 'NOT_FOUND', message: 'Shop order not found' } }]
    if (o.payment.reconciliationRequired) return [409, { error: { code: 'REFUND_REQUIRES_RECONCILIATION', message: 'This payment requires reconciliation.' } }]
    const max = v.subtotalCents + v.shippingCents + v.taxCents - o.refunds.filter((r) => r.vendorOrderId === v.id).reduce((a, r) => a + r.amountCents, 0)
    if (!Number.isInteger(b.amountCents) || b.amountCents < 1 || b.amountCents > max) return v422('amountCents', `Refund must be between $0.01 and ${money(max)}`)
    if (!String(b.reason || '').trim()) return v422('reason', 'Give a reason')
    o.refunds.push({ id: 'rfd_' + Date.now(), vendorOrderId: v.id, amountCents: b.amountCents, reason: b.reason, at: new Date().toISOString() })
    const full = b.amountCents === max
    if (full) v.status = 'refunded'
    v.history = [...v.history, { status: full ? 'refunded' : 'partially_refunded', at: new Date().toISOString() }]
    log(actor, `Refund ${money(b.amountCents)} on ${v.id}: ${b.reason}`)
    return ok(o)
  }
  if (method === 'PATCH' && (m = p.match(/^\/api\/admin\/reports\/([^/]+)$/))) {
    if (!['resolved', 'dismissed', 'open'].includes(b.status)) return v422('status', 'Invalid status')
    const r = state.reports.find((x) => x.id === m[1]); if (!r) return [404, { error: { code: 'NOT_FOUND', message: 'Report not found' } }]
    r.status = b.status; r.note = String(b.note || '')
    log(actor, `Report ${r.id} (${r.target}) → ${b.status}`)
    return ok({ id: r.id, status: r.status })
  }
  if (method === 'PATCH' && (m = p.match(/^\/api\/admin\/reviews\/([^/]+)$/))) {
    if (!['published', 'removed'].includes(b.status)) return v422('status', 'Invalid status')
    const r = state.reviews.find((x) => x.id === m[1]); if (!r) return [404, { error: { code: 'NOT_FOUND', message: 'Review not found' } }]
    r.status = b.status; log(actor, `Review ${r.id} → ${b.status}`)
    return ok(r)
  }
  if (method === 'PUT' && p === '/api/admin/settings') {
    const details = []
    if (b.platformFeeRate !== undefined && !(typeof b.platformFeeRate === 'number' && b.platformFeeRate >= 0 && b.platformFeeRate <= 0.3)) details.push({ field: 'platformFeeRate', message: 'Fee must be between 0% and 30%' })
    if (b.foundingQuota !== undefined && !(Number.isInteger(b.foundingQuota) && b.foundingQuota >= 0)) details.push({ field: 'foundingQuota', message: 'Enter a whole number' })
    if (b.payoutHold !== undefined) {   // like lib/payout-hold.ts payoutHoldErrors
      const v = b.payoutHold
      if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.enabled !== 'boolean') details.push({ field: 'payoutHold', message: 'Choose whether new-seller payouts are held' })
      else if (!Number.isInteger(v.days) || v.days < 1 || v.days > 60) details.push({ field: 'payoutHold.days', message: 'Enter a whole number of days from 1 to 60' })
    }
    if (b.featuredSchedule !== undefined) {   // like lib/featured-schedule.ts featuredScheduleErrors (shape and order only)
      const v = b.featuredSchedule
      if (!Array.isArray(v) || v.length > 24) details.push({ field: 'featuredSchedule', message: 'Send a list of at most 24 featured slots' })
      else v.forEach((x, i) => { if (!x || !['shop', 'product'].includes(x.kind) || typeof x.targetId !== 'string' || !(Date.parse(x.endsAt) > Date.parse(x.startsAt))) details.push({ field: `featuredSchedule.${i}`, message: 'Check this slot' }) })
    }
    if (details.length) return [422, { error: { code: 'VALIDATION_ERROR', message: 'Please check the highlighted fields.', details } }]
    for (const k of Object.keys(state.settings)) if (b[k] !== undefined) state.settings[k] = b[k]
    state.lastSettingsBody = b
    log(actor, `Settings updated: ${Object.keys(b).join(', ')}`)
    return ok(state.settings)
  }
  if (method === 'GET' && p === '/__last-settings') return ok(state.lastSettingsBody || null)
  return null
}
