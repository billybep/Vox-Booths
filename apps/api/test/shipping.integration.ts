// Shipping with Shippo (migration 0022) against a real database with every migration applied, connected as vb_app with
// the app's own search_path, exactly as the deployed API connects. Proves the 0022 checks, privileges, triggers and
// money functions: the label cost never exceeds the payout, is never written directly, stops at the seller transfer,
// and voids give it back; tracking moves the vendor order; quotes are single-use and shop-bound.
// Runs ONLY on the disposable cluster that docs/database/audit/tools/verify-shipping.sh creates (it checks
// cluster_name = 'vbx-shipping-verify'). Not discovered by `bun test`.
import { SQL } from 'bun'
import { createShippingStore } from '../src/lib/shipping-store'
import { createTrackingStore } from '../src/lib/shippo-tracking'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 4, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }
const err = async (fn: () => Promise<unknown>) => { try { await fn(); return 'ok' } catch (e: any) { return `${e?.errno ?? e?.code} ${String(e?.message ?? '').split(':')[0]}` } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-shipping-verify') throw new Error('not the disposable shipping-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v)

const HASH = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
for (const id of ['s1', 's2', 'b1']) await su`insert into voxbazaar.users (id, email, password_hash, full_name) values (${'usr_' + id}, ${id + '@example.test'}, ${HASH}, ${'User ' + id})`
await su`insert into voxbazaar.shops (id, slug, owner_id, name, city, state, status) values ('shp_1', 'one', 'usr_s1', 'One', 'Austin', 'TX', 'approved'), ('shp_2', 'two', 'usr_s2', 'Two', 'Austin', 'TX', 'approved')`
await su`insert into voxbazaar.categories (slug, name) values ('sh-ceramics', 'SH Ceramics') on conflict do nothing`
await su`insert into voxbazaar.products (id, shop_id, slug, title, category, price_cents) values ('prd_1', 'shp_1', 'sh-mug', 'Mug', 'sh-ceramics', 1000)`
const ITEMS = '[{"productId":"prd_1","title":"Mug","quantity":1,"unitCents":1000,"lineCents":1000}]'
// Vendor order: subtotal 1000 + shipping 600 - fee 50 = payout 1550.
async function order(n: string, opts: { paid?: boolean; delivery?: 'ship' | 'pickup'; shipping?: number; quote?: string | null; method?: string; labelCost?: number; db?: SQL } = {}) {
  const shipping = opts.shipping ?? 600, payout = 1000 + shipping - 50
  const payment = JSON.stringify(opts.paid === false ? { status: 'requires_payment', provider: 'stripe' } : { status: 'paid', provider: 'stripe', chargeId: 'ch_' + n })
  const db = opts.db ?? su
  await db.begin(async (tx) => {
    await tx`insert into voxbazaar.orders (id, buyer_id, email, access_key, contact, items_cents, shipping_cents, tax_cents, total_cents, payment) values
      (${'ord_' + n}, 'usr_b1', 'b1@example.test', ${'key_' + n}, '{}', 1000, ${shipping}, 0, ${1000 + shipping}, ${payment}::text::jsonb)`
    await tx`insert into voxbazaar.vendor_orders (id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, shipping_method, shipping_rate_quote_id, label_cost_cents) values
      (${'vo_' + n}, ${'ord_' + n}, 'shp_1', ${ITEMS}::text::jsonb, ${opts.delivery ?? 'ship'}, '[1,3]', 1000, ${shipping}, 0, 50, ${payout}, ${opts.delivery === 'pickup' ? 'preparing_pickup' : 'awaiting_shipment'}, ${opts.method ?? 'flat'}, ${opts.quote ?? null}, ${opts.labelCost ?? 0})`
  })
}
const vo = async (n: string) => (await su`select status, carrier, tracking, payout_cents, label_cost_cents, history from voxbazaar.vendor_orders where id = ${'vo_' + n}`)[0]
const PARCEL = JSON.stringify({ lengthTenthsIn: 100, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 12 })
const buy = (n: string, cost: number, opts: { shop?: string; actor?: string; txn?: string; shipment?: string } = {}) =>
  app`select record_label_purchase(${'vo_' + n}, ${opts.shop ?? 'shp_1'}, ${opts.actor ?? 'usr_s1'}, ${opts.shipment ?? 'shp_x_' + n}, 'USPS', 'usps_ground_advantage', 'Ground Advantage',
    ${'9400' + n.replace(/\D/g, '').padEnd(6, '1')}, 'https://tools.usps.com/t', ${opts.txn ?? 'txn_' + n}, 'rate_1', ${cost}, ${PARCEL}::text::jsonb) as id`

// ---------- existing rows and the API without shipping routes ----------
await order('legacy', { db: app })
{ const r = await vo('legacy'); check('an API insert without the new columns still works (flat, label cost 0)', r.label_cost_cents === 0 && r.payout_cents === 1550, r) }
await order('pick', { delivery: 'pickup', shipping: 0 })
check('pickup vendor orders keep shipping_method flat', (await su`select shipping_method from voxbazaar.vendor_orders where id = 'vo_pick'`)[0].shipping_method === 'flat')
check('a new vendor order cannot start with a label cost', (await err(() => order('lc', { labelCost: 10 }))).includes('VBX_LABEL_COST_ON_INSERT'))
check('live shipping without a quote is refused', (await err(() => order('lq', { method: 'live' }))).startsWith('23514'))

// ---------- addresses and presets (private, vb_app writes for the API) ----------
await app`insert into shop_addresses (id, shop_id, kind, name, line1, city, state, zip) values ('adr_1', 'shp_1', 'ship_from', 'One Studio', '1 Main St', 'Austin', 'TX', '78701')`
check('one ship-from address per shop', (await err(() => app`insert into shop_addresses (id, shop_id, kind, name, line1, city, state, zip) values ('adr_2', 'shp_1', 'ship_from', 'X', '2 Main St', 'Austin', 'TX', '78701')`)).startsWith('23505'))
check('a home return address without acknowledgement is refused', (await err(() => app`insert into shop_addresses (id, shop_id, kind, name, line1, city, state, zip, is_home_address) values ('adr_3', 'shp_1', 'return', 'Me', '3 Home Rd', 'Austin', 'TX', '78701', true)`)).startsWith('23514'))
await app`insert into shop_addresses (id, shop_id, kind, name, line1, city, state, zip, is_home_address, home_ack_at) values ('adr_3', 'shp_1', 'return', 'Me', '3 Home Rd', 'Austin', 'TX', '78701-1234', true, now())`
check('a home return address with acknowledgement is stored', (await su`select count(*)::int as n from voxbazaar.shop_addresses where shop_id = 'shp_1'`)[0].n === 2)
check('bad state or ZIP refused', (await err(() => app`update shop_addresses set zip = '7870' where id = 'adr_1'`)).startsWith('23514') && (await err(() => app`update shop_addresses set state = 'tx' where id = 'adr_1'`)).startsWith('23514'))
check('vb_app cannot move an address to another shop', (await err(() => app`update shop_addresses set shop_id = 'shp_2' where id = 'adr_1'`)).startsWith('42501'))
await app`insert into shop_parcel_presets (id, shop_id, name, length_tenths_in, width_tenths_in, height_tenths_in, weight_oz) values ('pp_1', 'shp_1', 'Mug box', 100, 80, 40, 12)`
check('parcel sizes must be positive integers', (await err(() => app`insert into shop_parcel_presets (id, shop_id, name, length_tenths_in, width_tenths_in, height_tenths_in, weight_oz) values ('pp_2', 'shp_1', 'Bad', 0, 80, 40, 12)`)).startsWith('23514'))

// ---------- live rate quotes ----------
const H = 'a'.repeat(64)
const quote = (id: string, shop: string, cents: number, expires = "now() + interval '30 minutes'") =>
  su.unsafe(`insert into voxbazaar.shipping_rate_quotes (id, shop_id, context_hash, shippo_shipment_id, shippo_rate_id, carrier, service_token, service_name, amount_cents, estimated_days, expires_at)
    values ('${id}', '${shop}', '${H}', 'shp_s', 'rate_${id}', 'USPS', 'usps_ground_advantage', 'Ground Advantage', ${cents}, 4, ${expires})`)
await app`insert into shipping_rate_quotes (id, shop_id, context_hash, shippo_shipment_id, shippo_rate_id, carrier, service_token, service_name, amount_cents, expires_at) values ('q_app', 'shp_1', ${H}, 'shp_s', 'rate_app', 'USPS', 'usps', 'Ground', 545, now() + interval '30 minutes')`
check('vb_app stores quotes', (await su`select count(*)::int as n from voxbazaar.shipping_rate_quotes where id = 'q_app'`)[0].n === 1)
check('vb_app cannot mark a quote used by hand', (await err(() => app`update shipping_rate_quotes set consumed_by_vendor_order_id = 'vo_legacy' where id = 'q_app'`)).startsWith('42501'))
check('a non-USD quote is refused', (await err(() => su.unsafe(`insert into voxbazaar.shipping_rate_quotes (id, shop_id, context_hash, shippo_shipment_id, shippo_rate_id, carrier, service_token, service_name, amount_cents, currency, expires_at) values ('q_cad', 'shp_1', '${H}', 's', 'r', 'X', 'x', 'x', 1, 'CAD', now() + interval '1 hour')`))).startsWith('23514'))
await quote('q_ok', 'shp_1', 600); await quote('q_other', 'shp_2', 600); await quote('q_cheap', 'shp_1', 400); await quote('q_old', 'shp_1', 600, "now() + interval '1 second'")
await order('live', { method: 'live', quote: 'q_ok', db: app })
check('a live vendor order consumes its quote', (await su`select consumed_by_vendor_order_id as v from voxbazaar.shipping_rate_quotes where id = 'q_ok'`)[0].v === 'vo_live')
check('a used quote cannot be used again', (await err(() => order('live2', { method: 'live', quote: 'q_ok' }))).includes('VBX_RATE_QUOTE_USED'))
check('another shop’s quote is refused', (await err(() => order('live3', { method: 'live', quote: 'q_other' }))).includes('VBX_RATE_QUOTE_MISMATCH'))
check('shipping must equal the quote amount', (await err(() => order('live4', { method: 'live', quote: 'q_cheap' }))).includes('VBX_RATE_QUOTE_AMOUNT'))
await Bun.sleep(1200)
check('an expired quote is refused', (await err(() => order('live5', { method: 'live', quote: 'q_old' }))).includes('VBX_RATE_QUOTE_EXPIRED'))
check('a pickup vendor order cannot use live shipping', (await err(() => order('live6', { method: 'live', quote: 'q_cheap', delivery: 'pickup', shipping: 400 }))).startsWith('23514'))

// ---------- label purchase ----------
await order('a')
check('vb_app cannot write label_cost_cents directly', (await err(() => app`update vendor_orders set label_cost_cents = 1 where id = 'vo_a'`)).startsWith('42501'))
check('vb_app cannot insert shipments directly', (await err(() => app`insert into shipments (id, vendor_order_id, shop_id, carrier, service_token, tracking_number, shippo_transaction_id, shippo_rate_id, label_cost_cents, parcel, purchased_by) values ('s', 'vo_a', 'shp_1', 'U', 'u', '94001111', 't', 'r', 1, '{}', 'usr_s1')`)).startsWith('42501'))
check('another shop cannot buy a label', (await err(() => buy('a', 500, { shop: 'shp_2', actor: 'usr_s2' }))).includes('VBX_NOT_YOURS'))
check('a non-owner actor cannot buy a label', (await err(() => buy('a', 500, { actor: 'usr_s2' }))).includes('VBX_NOT_YOURS'))
check('a label above the payout is refused', (await err(() => buy('a', 1551))).includes('VBX_LABEL_EXCEEDS_PAYOUT'))
check('a negative label cost is refused', (await err(() => buy('a', -1))).includes('VBX_LABEL_EXCEEDS_PAYOUT'))
const sa = (await buy('a', 545))[0].id
{ const r = await vo('a'); check('buying a label records the cost; payout stays the earnings; transfer = 1550 - 545', sa === 'shp_x_a' && r.label_cost_cents === 545 && r.payout_cents === 1550 && r.carrier === 'USPS' && r.tracking !== '', r) }
check('recording the same label again returns it (idempotent)', (await buy('a', 545))[0].id === 'shp_x_a' && (await vo('a')).label_cost_cents === 545)
check('a second active label for the same order is refused', (await err(() => buy('a', 100, { txn: 'txn_a2', shipment: 'shp_x_a2' }))).startsWith('23505'))
check('the purchase is in the shipment history', (await su`select to_status, source from voxbazaar.shipment_status_history where shipment_id = 'shp_x_a'`)[0]?.to_status === 'label_purchased')
await order('unpaid', { paid: false })
check('an unpaid order cannot get a label', (await err(() => buy('unpaid', 100))).includes('VBX_PAYMENT_NOT_CONFIRMED'))
check('a pickup order cannot get a label', (await err(() => buy('pick', 0))).includes('VBX_ORDER_NOT_AWAITING_SHIPMENT'))
check('vb_app cannot change a shipment status directly', (await err(() => app`update shipments set status = 'delivered' where id = 'shp_x_a'`)).startsWith('42501'))
check('a shipment keeps its cost (trigger)', (await err(() => su`update voxbazaar.shipments set label_cost_cents = 1 where id = 'shp_x_a'`)).includes('VBX_SHIPMENT_IMMUTABLE'))

// ---------- void ----------
check('another shop cannot void', (await err(() => app`select request_label_void('shp_x_a', 'shp_2', 'usr_s2')`)).includes('VBX_NOT_YOURS'))
await app`select request_label_void('shp_x_a', 'shp_1', 'usr_s1')`
await app`select settle_label_void('shp_x_a', false, 'webhook')`
check('a refused void returns to label_purchased with the cost kept', (await su`select status from voxbazaar.shipments where id = 'shp_x_a'`)[0].status === 'label_purchased' && (await vo('a')).label_cost_cents === 545)
await app`select request_label_void('shp_x_a', 'shp_1', 'usr_s1')`
await app`select settle_label_void('shp_x_a', true, 'webhook')`
{ const r = await vo('a'); const s = (await su`select status, voided_at from voxbazaar.shipments where id = 'shp_x_a'`)[0]
  check('a refunded void gives the cost back and clears the tracking', s.status === 'voided' && s.voided_at && r.label_cost_cents === 0 && r.tracking === '' && r.carrier === '', { r, s }) }
check('a voided label cannot be voided again', (await err(() => app`select request_label_void('shp_x_a', 'shp_1', 'usr_s1')`)).includes('VBX_LABEL_NOT_VOIDABLE'))
const sb = (await buy('a', 600, { txn: 'txn_a3', shipment: 'shp_x_a3' }))[0].id
check('a replacement label can be bought after a void', sb === 'shp_x_a3' && (await vo('a')).label_cost_cents === 600)

// ---------- seller transfer stops label changes ----------
await order('t'); await buy('t', 300)
await su`insert into voxbazaar.seller_transfer_operations (vendor_order_id, idempotency_key, amount_cents, destination_account_id, source_charge_id) values ('vo_t', 'idem_t', 1250, 'acct_1', 'ch_t')`
check('no void once a transfer exists', (await err(() => app`select request_label_void('shp_x_t', 'shp_1', 'usr_s1')`)).includes('VBX_TRANSFER_EXISTS'))
await order('t2')
await su`insert into voxbazaar.seller_transfer_operations (vendor_order_id, idempotency_key, amount_cents, destination_account_id, source_charge_id) values ('vo_t2', 'idem_t2', 1550, 'acct_1', 'ch_t2')`
check('no label once a transfer exists', (await err(() => buy('t2', 100))).includes('VBX_TRANSFER_EXISTS'))
await order('t3'); await buy('t3', 200); await app`select request_label_void('shp_x_t3', 'shp_1', 'usr_s1')`
await su`insert into voxbazaar.seller_transfer_operations (vendor_order_id, idempotency_key, amount_cents, destination_account_id, source_charge_id) values ('vo_t3', 'idem_t3', 1350, 'acct_1', 'ch_t3')`
check('settling a refund is refused if a transfer appeared meanwhile', (await err(() => app`select settle_label_void('shp_x_t3', true, 'webhook')`)).includes('VBX_TRANSFER_EXISTS') && (await vo('t3')).label_cost_cents === 200)

// ---------- tracking ----------
check('an unknown tracking status is refused', (await err(() => app`select apply_tracking_status('shp_x_a3', 'lost', '', 'webhook')`)).includes('VBX_TRACKING_STATUS'))
await app`select apply_tracking_status('shp_x_a3', 'in_transit', 'TRANSIT', 'webhook')`
{ const r = await vo('a'); check('first movement ships the vendor order and appends history', r.status === 'shipped' && r.history.at(-1)?.status === 'shipped', r) }
await app`select apply_tracking_status('shp_x_a3', 'in_transit', 'TRANSIT', 'reconcile')`
check('the same status again is a no-op that stamps the check time', (await su`select count(*)::int as n from voxbazaar.shipment_status_history where shipment_id = 'shp_x_a3'`)[0].n === 2
  && (await su`select last_tracking_check_at from voxbazaar.shipments where id = 'shp_x_a3'`)[0].last_tracking_check_at !== null)
await app`select apply_tracking_status('shp_x_a3', 'delivered', 'DELIVERED', 'webhook')`
{ const r = await vo('a'); check('delivered delivers the vendor order', r.status === 'delivered' && r.history.at(-1)?.status === 'delivered', r) }
check('order status history records shipped and delivered', (await su`select string_agg(to_status, ',' order by id) as s from voxbazaar.order_status_history where vendor_order_id = 'vo_a'`)[0].s === 'awaiting_shipment,shipped,delivered')
check('a delivered shipment cannot go back in transit', (await err(() => app`select apply_tracking_status('shp_x_a3', 'in_transit', '', 'webhook')`)).includes('VBX_INVALID_TRANSITION'))
await order('d'); await buy('d', 100)
await app`select apply_tracking_status('shp_x_d', 'delivered', 'DELIVERED', 'reconcile')`
check('a missed in-transit event still ships then delivers', (await vo('d')).status === 'delivered')
check('vb_app may stamp last_tracking_check_at', (await err(() => app`update shipments set last_tracking_check_at = now() where id = 'shp_x_d'`)) === 'ok')

// ---------- webhook inbox ----------
const K = (c: string) => c.repeat(64)
await app`insert into shippo_webhook_events (id, dedupe_key, event_type, object_id, authenticated_by) values ('we_1', ${K('1')}, 'track_updated', 'obj_1', 'url_token')`
check('a duplicate webhook is refused by its dedupe key', (await err(() => app`insert into shippo_webhook_events (id, dedupe_key, event_type, object_id, authenticated_by) values ('we_2', ${K('1')}, 'track_updated', 'obj_1', 'url_token')`)).startsWith('23505'))
check('processed needs processed_at', (await err(() => app`update shippo_webhook_events set status = 'processed' where id = 'we_1'`)).startsWith('23514'))
await app`update shippo_webhook_events set status = 'processed', processed_at = now(), attempts = 1, outcome = 'applied' where id = 'we_1'`
check('vb_app cannot rewrite what a webhook was', (await err(() => app`update shippo_webhook_events set object_id = 'x' where id = 'we_1'`)).startsWith('42501'))

// ---------- lib/shipping-store.ts as vb_app ----------
{
  const st = createShippingStore(app)
  const base = { name: 'Two Studio', line1: '9 Elm St', line2: '', city: 'Austin', state: 'TX', zip: '78702', phone: '', is_home_address: false, home_ack_at: null, shippo_address_id: null, validated_at: null }
  await st.saveAddress('shp_2', 'ship_from', 'adr_s1', base)
  const again = await st.saveAddress('shp_2', 'ship_from', 'adr_s2', { ...base, line1: '10 Elm St', validated_at: new Date() })
  check('store: saving again updates the same address (upsert)', again.id === 'adr_s1' && again.line1 === '10 Elm St' && again.validated_at !== null, again)
  check('store: addresses are per shop', (await st.addresses('shp_2')).length === 1 && (await st.addresses('shp_1')).every((a) => a.shop_id === 'shp_1'))
  const p = await st.createPreset('shp_2', 'pkg_s1', { name: 'Box', length_tenths_in: 100, width_tenths_in: 80, height_tenths_in: 40, weight_oz: 12 })
  check('store: preset created', p.weight_oz === 12)
  check('store: another shop cannot update or delete it', (await st.updatePreset('shp_1', 'pkg_s1', { name: 'X', length_tenths_in: 1, width_tenths_in: 1, height_tenths_in: 1, weight_oz: 1 })) === null && (await st.deletePreset('shp_1', 'pkg_s1')) === false)
  const merged = await st.mergeShopShipping('shp_2', { liveRates: true, defaultParcelPresetId: 'pkg_s1' })
  check('store: mergeShopShipping keeps the flat-rate keys', merged.liveRates === true && merged.defaultParcelPresetId === 'pkg_s1' && typeof merged.flatRateCents === 'number', merged)
  check('store: delete address', (await st.deleteAddress('shp_2', 'ship_from')) === true && (await st.addresses('shp_2')).length === 0)
}

// ---------- rate quotes through the store (lib/live-rates.ts uses these) ----------
{
  const st = createShippingStore(app)
  await su`update voxbazaar.products set weight_oz = 10.5 where id = 'prd_1'`
  await app`insert into shop_parcel_presets (id, shop_id, name, length_tenths_in, width_tenths_in, height_tenths_in, weight_oz) values ('pkg_1', 'shp_1', 'Mailer', 90, 60, 20, 6)`
  await st.mergeShopShipping('shp_1', { liveRates: true, defaultParcelPresetId: 'pkg_1' })
  const ctx = await st.rateContext('shp_1', ['prd_1', 'prd_missing'])
  check('store: rateContext gives the ship-from, the default preset and item weights', ctx.shipFrom?.id === 'adr_1' && ctx.preset?.id === 'pkg_1' && ctx.weights.prd_1 === 10.5 && !('prd_missing' in ctx.weights), ctx)
  { const other = await st.rateContext('shp_2', ['prd_1']); check('store: rateContext never reads another shop', other.preset?.shop_id === 'shp_2' && other.shipFrom === null && Object.keys(other.weights).length === 0, other) }
  const H = 'c0ffee'.repeat(10) + 'c0ff', soon = new Date(Date.now() + 20 * 60_000)
  const row = (id: string, cents: number, over: Record<string, unknown> = {}) => ({ id, shop_id: 'shp_1', context_hash: H, shippo_shipment_id: 'shp_s_' + id, shippo_rate_id: 'rate_' + id, carrier: 'USPS', service_token: 'usps_ground_advantage', service_name: 'Ground Advantage', amount_cents: cents, estimated_days: 3, expires_at: soon, ...over })
  await st.saveQuotes([row('rq_s1', 700), row('rq_s2', 450), row('rq_old', 300, { expires_at: new Date(Date.now() + 1000) })])
  const fresh = await st.freshQuotes('shp_1', H, new Date(Date.now() + 5000))
  check('store: freshQuotes skips expired quotes and sorts by price', fresh.map((q) => q.id).join(',') === 'rq_s2,rq_s1', fresh.map((q) => q.id))
  check('store: freshQuotes is per shop and per context', (await st.freshQuotes('shp_2', H, new Date())).length === 0 && (await st.freshQuotes('shp_1', 'd'.repeat(64), new Date())).length === 0)
  check('store: quotesByIds', (await st.quotesByIds(['rq_s1', 'rq_s2', 'nope'])).length === 2 && (await st.quotesByIds([])).length === 0)
  // The checkout insert: live method with a matching stored quote is accepted and consumes it; reuse is refused.
  await order('live1', { db: app, method: 'live', quote: 'rq_s1', shipping: 700 })
  const used = (await st.quotesByIds(['rq_s1']))[0]
  check('order: a live quote is consumed by the vendor order', used.consumed_by_vendor_order_id === 'vo_live1', used)
  check('store: a consumed quote is no longer fresh', (await st.freshQuotes('shp_1', H, new Date())).every((q) => q.id !== 'rq_s1'))
  check('order: a used quote is refused', (await err(() => order('live2', { db: app, method: 'live', quote: 'rq_s1', shipping: 700 }))).includes('VBX_RATE_QUOTE'))
  check('order: a live quote with another amount is refused', (await err(() => order('live3', { db: app, method: 'live', quote: 'rq_s2', shipping: 999 }))).includes('VBX_RATE_QUOTE'))
}

// ---------- labels through the store (routes/labels.ts uses these) ----------
{
  const st = createShippingStore(app)
  await order('lbl1', { db: app })
  const lo = await st.labelOrder('shp_1', 'vo_lbl1')
  check('store: labelOrder reads the order for its shop only', lo?.payment_status === 'paid' && lo.has_transfer === false && lo.address !== undefined && (await st.labelOrder('shp_2', 'vo_lbl1')) === null, lo)
  const P = { vendorOrderId: 'vo_lbl1', shopId: 'shp_1', actor: 'usr_s1', carrier: 'USPS', serviceToken: 'usps_ground_advantage', serviceName: 'Ground Advantage',
    trackingNumber: '9400111', trackingUrl: '', rateId: 'rate_l1', labelCostCents: 545, parcel: { lengthTenthsIn: 100, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 12 } }
  const id = await st.withLabelLock('vo_lbl1', (tx) => tx.recordLabel({ ...P, shipmentId: 'shpm_l1', transactionId: 'txn_l1' }))
  check('store: recordLabel under the label lock', id === 'shpm_l1' && (await vo('lbl1')).label_cost_cents === 545)
  check('store: recordLabel is idempotent on the Shippo transaction', (await st.recordLabel({ ...P, shipmentId: 'shpm_l1b', transactionId: 'txn_l1' })) === 'shpm_l1')
  check('store: activeShipment and activeShipments', (await st.activeShipment('vo_lbl1'))?.id === 'shpm_l1' && (await st.activeShipments('shp_1', ['vo_lbl1'])).length === 1 && (await st.activeShipments('shp_2', ['vo_lbl1'])).length === 0)
  check('store: shipment is per shop', (await st.shipment('shp_2', 'shpm_l1')) === null && (await st.shipment('shp_1', 'shpm_l1'))?.label_cost_cents === 545)
  check('store: a second active label is refused', (await err(() => st.recordLabel({ ...P, shipmentId: 'shpm_l2', transactionId: 'txn_l2' }))).includes('shipments_one_active_label_idx'))
  check('store: requestVoid then settleVoid(refunded) gives the cost back', (await st.requestVoid('shpm_l1', 'shp_1', 'usr_s1')) === 'void_requested' && (await st.settleVoid('shpm_l1', true, 'seller')) === 'voided' && (await vo('lbl1')).label_cost_cents === 0)
  check('store: another seller cannot void', (await err(() => st.requestVoid('shpm_l1', 'shp_2', 'usr_s2'))).includes('VBX_NOT_YOURS'))
}

// ---------- tracking through the store (lib/shippo-tracking.ts uses these) ----------
{
  const st = createShippingStore(app), tr = createTrackingStore(app)
  await order('trk1', { db: app })
  const P = { vendorOrderId: 'vo_trk1', shopId: 'shp_1', actor: 'usr_s1', carrier: 'USPS', serviceToken: 'usps_ground_advantage', serviceName: 'Ground Advantage',
    trackingNumber: '9400222', trackingUrl: '', rateId: 'rate_t1', labelCostCents: 400, parcel: { lengthTenthsIn: 100, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 12 } }
  await st.recordLabel({ ...P, shipmentId: 'shpm_t1', transactionId: 'txn_t1' })
  const D = 'e'.repeat(64)
  check('tracking: vb_app stores a webhook event once per dedupe key', (await tr.insertEvent({ id: 'swe_1', dedupe_key: D, event_type: 'track_updated', object_id: 'usps:9400222', authenticated_by: 'url_token' })) === true
    && (await tr.insertEvent({ id: 'swe_2', dedupe_key: D, event_type: 'track_updated', object_id: 'usps:9400222', authenticated_by: 'url_token' })) === false)
  const due = await tr.dueEvents(10)
  check('tracking: the new event is due', due.length === 1 && due[0].id === 'swe_1' && due[0].attempts === 0, due)
  check('tracking: claim is single-winner on the attempt count', (await tr.claimEvent('swe_1', 0)) === true && (await tr.claimEvent('swe_1', 0)) === false)
  await tr.finishEvent('swe_1', 'failed', 'x'.repeat(300))
  check('tracking: a failed event stays due with its outcome cut to 200', (await tr.dueEvents(10)).length === 1 && (await su`select length(outcome) as n from voxbazaar.shippo_webhook_events where id = 'swe_1'`)[0].n === 200)
  await tr.finishEvent('swe_1', 'processed', 'ok')
  check('tracking: a processed event is no longer due', (await tr.dueEvents(10)).length === 0)
  check('tracking: vb_app cannot change the event type or object', (await err(() => app`update shippo_webhook_events set object_id = 'x' where id = 'swe_1'`)).startsWith('42501'))
  check('tracking: shipmentsByTracking matches the carrier token', (await tr.shipmentsByTracking('usps', '9400222')).length === 1 && (await tr.shipmentsByTracking('ups', '9400222')).length === 0)
  check('tracking: shipmentByTransaction', (await tr.shipmentByTransaction('txn_t1'))?.id === 'shpm_t1' && (await tr.shipmentByTransaction('nope')) === null)
  const since = new Date(Date.now() - 86400_000)
  check('tracking: a new label is due for a tracking check', (await tr.dueForTracking(new Date(), since, 50)).some((s) => s.id === 'shpm_t1'))
  await tr.touchTracking('shpm_t1')
  check('tracking: touchTracking moves it out of the window', !(await tr.dueForTracking(new Date(Date.now() - 60_000), since, 50)).some((s) => s.id === 'shpm_t1'))
  const moved = await tr.applyTracking('shpm_t1', 'in_transit', 'TRANSIT', 'webhook')
  check('tracking: in_transit marks the vendor order shipped', moved.before === 'awaiting_shipment' && moved.after === 'shipped' && (await vo('trk1')).status === 'shipped', moved)
  const again = await tr.applyTracking('shpm_t1', 'in_transit', 'TRANSIT', 'webhook')
  check('tracking: the same status again changes nothing', again.before === 'shipped' && again.after === 'shipped', again)
  const done = await tr.applyTracking('shpm_t1', 'delivered', 'DELIVERED', 'reconcile')
  check('tracking: delivered marks the vendor order delivered', done.before === 'shipped' && done.after === 'delivered', done)
  check('tracking: a delivered shipment is no longer polled', !(await tr.dueForTracking(new Date(Date.now() + 86400_000), since, 50)).some((s) => s.id === 'shpm_t1'))
  check('tracking: history records the tracking statuses', (await su`select string_agg(to_status, ',' order by id) as s from voxbazaar.shipment_status_history where shipment_id = 'shpm_t1'`)[0].s === 'label_purchased,in_transit,delivered')
  check('tracking: a bad status is refused', (await err(() => tr.applyTracking('shpm_t1', 'label_purchased' as any, '', 'reconcile'))).includes('VBX_TRACKING_STATUS'))
  await order('trk2', { db: app })
  await st.recordLabel({ ...P, vendorOrderId: 'vo_trk2', trackingNumber: '9400333', shipmentId: 'shpm_t2', transactionId: 'txn_t2' })
  await st.requestVoid('shpm_t2', 'shp_1', 'usr_s1')
  check('tracking: pendingVoids lists void_requested labels', (await tr.pendingVoids(10)).some((s) => s.id === 'shpm_t2'))
  check('tracking: settleVoid(refused) keeps the label and its cost', (await tr.settleVoid('shpm_t2', false, 'reconcile')) === 'label_purchased' && (await vo('trk2')).label_cost_cents === 400)
}

// ---------- privileges ----------
const anon = (await su`select count(*)::int as n from information_schema.role_table_grants where table_schema = 'voxbazaar' and grantee in ('PUBLIC', 'anon', 'authenticated') and table_name in ('shop_addresses', 'shop_parcel_presets', 'shipping_rate_quotes', 'shipments', 'shipment_status_history', 'shippo_webhook_events')`)[0].n
check('no grants to PUBLIC, anon or authenticated', anon === 0, anon)
const fns = (await su`select string_agg(p.proname, ',' order by p.proname) as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'voxbazaar' and has_function_privilege('vb_app', p.oid, 'EXECUTE') and p.proname in ('record_label_purchase', 'request_label_void', 'settle_label_void', 'apply_tracking_status', 'vendor_orders_guard_shipping', 'vendor_orders_consume_quote', 'shipments_check_transition', 'shipments_record_status')`)[0].f
check('vb_app executes only the four money/tracking functions', fns === 'apply_tracking_status,record_label_purchase,request_label_void,settle_label_void', fns)

console.log(`shipping integration: ${passed} passed, ${failed} failed`)
await app.close(); await su.close()
process.exit(failed ? 1 : 0)
