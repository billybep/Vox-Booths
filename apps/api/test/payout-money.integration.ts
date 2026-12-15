// New-seller payout hold and the Money view's transfer query against a real database with every migration applied,
// connected as vb_app with the app's own search_path, like the deployed API. Proves the SQL of
// SqlPaymentTransaction.payoutHoldUntil (settings + first paid sale), that vb_app can park a transfer operation as
// PAYOUT_HOLD with its frozen amount, and that transfersFor + sellerMoney put it in the "held" bucket. The decision logic
// itself (when to hold, release on recovery) is covered by test/durable-payments.cases.ts.
// Runs ONLY on the disposable cluster that docs/database/audit/tools/verify-payout-money.sh creates (it checks
// cluster_name = 'vbx-payout-verify'). Not discovered by `bun test`.
import { SQL } from 'bun'
import { SqlPaymentTransaction } from '../src/lib/payment-store'
import { sellerMoney, transfersFor } from '../src/lib/seller-money'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 4, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-payout-verify') throw new Error('not the disposable payout-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v)

// Fixtures (superuser): one approved shop with two paid, delivered orders 5 days apart,
// plus a second shop with no sales.
const H = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
await su`insert into voxbazaar.users (id, email, password_hash, full_name) values
  ('usr_ph_buyer', 'phb@example.test', ${H}, 'PH Buyer'), ('usr_ph_s1', 'phs1@example.test', ${H}, 'PH Seller'), ('usr_ph_s2', 'phs2@example.test', ${H}, 'PH Seller 2')`
await su`insert into voxbazaar.shops (id, owner_id, slug, name, city, state, status) values
  ('shp_ph1', 'usr_ph_s1', 'ph-one', 'PH One', 'Austin', 'TX', 'approved'), ('shp_ph2', 'usr_ph_s2', 'ph-two', 'PH Two', 'Austin', 'TX', 'approved')`
await su`insert into voxbazaar.categories (slug, name) values ('ph-ceramics', 'PH Ceramics') on conflict do nothing`
await su`insert into voxbazaar.products (id, shop_id, slug, title, category, price_cents) values ('prd_ph1', 'shp_ph1', 'ph-mug', 'Mug', 'ph-ceramics', 1000)`
const FIRST = '2026-12-01T15:00:00.000Z', SECOND = '2026-12-06T15:00:00.000Z'
for (const [n, at] of [[1, FIRST], [2, SECOND]] as const) {
  await su.begin(async (tx: any) => {   // order totals are checked against the vendor orders at commit
    await tx`insert into voxbazaar.orders (id, buyer_id, email, access_key, contact, items_cents, shipping_cents, tax_cents, total_cents, payment, created_at) values
      (${'ord_ph' + n}, 'usr_ph_buyer', 'phb@example.test', ${'key_ph' + n}, '{}', 1000, 0, 0, 1000, ${JSON.stringify({ status: 'paid', provider: 'stripe', chargeId: 'ch_ph' + n })}::text::jsonb, ${at})`
    await tx`insert into voxbazaar.vendor_orders (id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, created_at) values
      (${'vo_ph' + n}, ${'ord_ph' + n}, 'shp_ph1', '[{"productId":"prd_ph1","title":"Mug","quantity":1,"unitCents":1000,"lineCents":1000}]', 'ship', '[1,3]', 1000, 0, 0, 50, 950, 'delivered', ${at})`
  })
}
// An unpaid order earlier than both must not start the hold.
await su.begin(async (tx: any) => {
  await tx`insert into voxbazaar.orders (id, buyer_id, email, access_key, contact, items_cents, shipping_cents, tax_cents, total_cents, payment, created_at) values
    ('ord_ph0', 'usr_ph_buyer', 'phb@example.test', 'key_ph0', '{}', 1000, 0, 0, 1000, '{"status":"requires_payment","provider":"stripe"}', '2026-11-01T15:00:00Z')`
  await tx`insert into voxbazaar.vendor_orders (id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status, created_at) values
    ('vo_ph0', 'ord_ph0', 'shp_ph1', '[{"productId":"prd_ph1","title":"Mug","quantity":1,"unitCents":1000,"lineCents":1000}]', 'ship', '[1,3]', 1000, 0, 0, 50, 950, 'awaiting_shipment', '2026-11-01T15:00:00Z')`
})

const holdOf = (shopId: string) => app.begin((tx: any) => new SqlPaymentTransaction(tx).payoutHoldUntil(shopId))
const setHold = (v: unknown) => su`insert into voxbazaar.settings (key, value) values ('payoutHold', ${JSON.stringify(v)}::text::jsonb) on conflict (key) do update set value = excluded.value`

check('no setting row: no hold (off by default)', await holdOf('shp_ph1') === null)
await setHold({ enabled: false, days: 14 })
check('switched off: no hold', await holdOf('shp_ph1') === null)
await setHold({ enabled: true, days: 14 })
const until = await holdOf('shp_ph1')
check('switched on: the hold ends 14 days after the first PAID sale (unpaid orders ignored)', until === '2026-12-15T15:00:00.000Z', until)
check('a shop without a paid sale has no hold yet', await holdOf('shp_ph2') === null)
await setHold({ enabled: true, days: 999 })
check('a stored out-of-range value is clamped to 60 days', await holdOf('shp_ph1') === '2027-01-30T15:00:00.000Z')
await setHold({ enabled: 'yes' })
check('a malformed setting means no hold', await holdOf('shp_ph1') === null)

// vb_app parks a queued transfer as PAYOUT_HOLD (the transfer worker's write), amount and destination unchanged.
await app.begin(async (tx: any) => {
  const t = new SqlPaymentTransaction(tx), at = new Date().toISOString()
  for (const n of [1, 2]) await t.insertOperation({ vendor_order_id: 'vo_ph' + n, idempotency_key: 'vb-transfer-test-ph' + n, amount_cents: 950, currency: 'USD',
    destination_account_id: 'acct_ph1', source_charge_id: 'ch_ph' + n, stripe_transfer_id: null, state: 'pending', attempt_count: 0,
    lease_expires_at: null, last_error_code: null, created_at: at, updated_at: at, completed_at: null })
  const op = (await t.operation('vo_ph1'))!
  op.last_error_code = 'PAYOUT_HOLD'
  check('vb_app saves a held transfer (column grants)', await t.saveOperation(op) === true)
})
{ const [op] = await su`select state, attempt_count, amount_cents, destination_account_id, last_error_code from voxbazaar.seller_transfer_operations where vendor_order_id = 'vo_ph1'`
  check('the held transfer stays pending with its frozen amount and destination', op.state === 'pending' && op.attempt_count === 0 && op.amount_cents === 950 && op.destination_account_id === 'acct_ph1' && op.last_error_code === 'PAYOUT_HOLD', op) }

// The Money view: the payouts route's transfer query as vb_app, then the buckets.
const vos = [...await app`select vo.* from vendor_orders vo join orders o on o.id = vo.order_id where vo.shop_id = 'shp_ph1' and o.payment->>'status' = 'paid'`]
const transfers = await transfersFor(app, vos.map((v: any) => v.id))
check('transfersFor reads the operations of the given vendor orders only', transfers.length === 2 && transfers.every((t) => ['vo_ph1', 'vo_ph2'].includes(t.vendor_order_id)), transfers)
check('transfersFor with no ids makes no query and returns []', (await transfersFor(app, [])).length === 0)
const money = sellerMoney(vos as any, transfers, new Date('2026-12-08T15:00:00Z'), 12, '2026-12-15T15:00:00.000Z')
check('money: the held transfer is "held", the other is "sending", and the hold shows its end',
  money.payouts.heldCents === 950 && money.payouts.sendingCents === 950 && money.hold?.until === '2026-12-15T15:00:00.000Z', money.payouts)
check('money: amounts are integer cents', Object.values(money.payouts).every((v) => v === null || typeof v === 'string' || Number.isSafeInteger(v)))

console.log(`RESULT ${failed ? 'FAIL' : 'PASS'} passed=${passed} failed=${failed}`)
await app.close(); await su.close()
process.exit(failed ? 1 : 0)
