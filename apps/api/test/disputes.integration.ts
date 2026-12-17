// Migration 0024 (seller disputes) with lib/disputes.ts + routes/disputes.ts's SQL store and the transfer hold, against a
// DISPOSABLE cluster as vb_app with the app's own search_path, like the deployed API.
// Runs ONLY on the cluster that docs/database/audit/tools/verify-disputes.sh creates (cluster_name 'vbx-disputes-verify').
// Not discovered by `bun test`.
import { SQL } from 'bun'
import { createDisputeRecorder } from '../src/lib/disputes'
import { sqlDisputeStore } from '../src/routes/disputes'
import { SqlPaymentTransaction } from '../src/lib/payment-store'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 4, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }
const err = async (fn: () => Promise<unknown>) => { try { await fn(); return 'ok' } catch (e: any) { return `${e?.errno ?? e?.code} ${String(e?.message ?? '').split(':')[0]}` } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-disputes-verify') throw new Error('not the disposable disputes-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v)

// Fixtures (superuser): one paid order of 4000 cents across two shops (3000 + 1000); shop 1 was already paid 2850.
const H = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
await su`insert into voxbazaar.users (id, email, password_hash, full_name) values
  ('usr_dp_b', 'dpb@example.test', ${H}, 'DP Buyer'), ('usr_dp_1', 'dp1@example.test', ${H}, 'DP One'), ('usr_dp_2', 'dp2@example.test', ${H}, 'DP Two')`
await su`insert into voxbazaar.shops (id, owner_id, slug, name, city, state, status) values
  ('shp_dp1', 'usr_dp_1', 'dp-one', 'DP One', 'Austin', 'TX', 'approved'), ('shp_dp2', 'usr_dp_2', 'dp-two', 'DP Two', 'Austin', 'TX', 'approved')`
await su`insert into voxbazaar.categories (slug, name) values ('dp-ceramics', 'DP Ceramics') on conflict do nothing`
await su`insert into voxbazaar.products (id, shop_id, slug, title, category, price_cents) values ('prd_dp1', 'shp_dp1', 'dp-mug', 'Mug', 'dp-ceramics', 1000),
  ('prd_dp2', 'shp_dp2', 'dp-bowl', 'Bowl', 'dp-ceramics', 1000)`
const ITEM3 = '[{"productId":"prd_dp1","title":"Mug","quantity":3,"unitCents":1000,"lineCents":3000}]'
const ITEM1 = '[{"productId":"prd_dp2","title":"Bowl","quantity":1,"unitCents":1000,"lineCents":1000}]'
await su.begin(async (tx: any) => {
  await tx`insert into voxbazaar.orders (id, buyer_id, email, access_key, contact, items_cents, shipping_cents, tax_cents, total_cents, payment) values
    ('ord_dp1', 'usr_dp_b', 'dpb@example.test', 'key_dp1', '{}', 4000, 0, 0, 4000, ${JSON.stringify({ status: 'paid', provider: 'stripe', chargeId: 'ch_dp1' })}::text::jsonb)`
  await tx`insert into voxbazaar.vendor_orders (id, order_id, shop_id, items, delivery, processing_days, subtotal_cents, shipping_cents, tax_cents, platform_fee_cents, payout_cents, status) values
    ('vo_dp1', 'ord_dp1', 'shp_dp1', ${ITEM3}::text::jsonb, 'ship', '[1,3]', 3000, 0, 0, 150, 2850, 'delivered'),
    ('vo_dp2', 'ord_dp1', 'shp_dp2', ${ITEM1}::text::jsonb, 'ship', '[1,3]', 1000, 0, 0, 50, 950, 'awaiting_shipment')`
})
await app.begin(async (tx: any) => {
  const at = new Date().toISOString()
  await new SqlPaymentTransaction(tx).insertOperation({ vendor_order_id: 'vo_dp1', idempotency_key: 'vb-transfer-test-dp1', amount_cents: 2850, currency: 'USD',
    destination_account_id: 'acct_dp1', source_charge_id: 'ch_dp1', stripe_transfer_id: null, state: 'pending', attempt_count: 0,
    lease_expires_at: null, last_error_code: null, created_at: at, updated_at: at, completed_at: null })
})
await su`update voxbazaar.seller_transfer_operations set state = 'succeeded', stripe_transfer_id = 'tr_dp1', attempt_count = 1, completed_at = now() where vendor_order_id = 'vo_dp1'`

const held = (shop: string) => app.begin((tx: any) => new SqlPaymentTransaction(tx).disputeHold(shop))
const rows = async () => await su`select vendor_order_id, amount_cents, transferred_cents, recovery_cents, status from voxbazaar.seller_disputes order by vendor_order_id`
const history = async (id: string) => (await su`select string_agg(coalesce(from_status, '-') || '>' || to_status, ',' order by id) as h from voxbazaar.seller_dispute_history where seller_dispute_id = ${id}`)[0].h

// ---------- the recorder, as the Stripe webhook uses it ----------
check('no hold before any dispute', (await held('shp_dp1')) === false)
let n = 0
const record = createDisputeRecorder(sqlDisputeStore(app), { uid: (p) => `${p}_it${++n}` })
check('a new dispute is applied', (await record({ id: 'dp_IT1', charge: 'ch_dp1', amount: 4000, currency: 'usd', status: 'needs_response', reason: 'fraudulent' }, false)) === 'applied')
const r1 = await rows()
check('each shop order gets its share; recovery is capped at what was transferred',
  JSON.stringify(r1.map((r: any) => [r.vendor_order_id, r.amount_cents, r.transferred_cents, r.recovery_cents, r.status])) ===
  JSON.stringify([['vo_dp1', 3000, 2850, 2850, 'open'], ['vo_dp2', 1000, 0, 0, 'open']]), r1)
check('both shops are held while the dispute is open', (await held('shp_dp1')) && (await held('shp_dp2')))
check('a replay changes nothing', (await record({ id: 'dp_IT1', charge: 'ch_dp1', amount: 4000, status: 'needs_response' }, false)) === 'ignored')
check('lost moves open rows to lost', (await record({ id: 'dp_IT1', charge: 'ch_dp1', amount: 4000, status: 'lost' }, false)) === 'applied' && (await rows()).every((r: any) => r.status === 'lost'))
check('a late "won" event does not reopen a lost dispute', (await record({ id: 'dp_IT1', charge: 'ch_dp1', amount: 4000, status: 'won' }, false)) === 'ignored')
check('an unknown charge is ignored', (await record({ id: 'dp_IT2', charge: 'ch_unknown', amount: 1 }, false)) === 'ignored')

// ---------- staff resolution as vb_app (the PATCH route's update) ----------
const [{ id: d1 }] = await su`select id from voxbazaar.seller_disputes where vendor_order_id = 'vo_dp1'`
const [{ id: d2 }] = await su`select id from voxbazaar.seller_disputes where vendor_order_id = 'vo_dp2'`
check('lost -> recovered by staff', (await err(() => app`update seller_disputes set status = 'recovered', note = 'Reversed', resolved_by = 'staff@example.test', resolved_at = now() where id = ${d1}`)) === 'ok')
check('shop 1 is released once its row is resolved', (await held('shp_dp1')) === false && (await held('shp_dp2')) === true)
check('history records each status change with the actor', (await history(d1)) === '->open,open>lost,lost>recovered', await history(d1))
check('recovered is final', (await err(() => app`update seller_disputes set status = 'written_off' where id = ${d1}`)).includes('VBX_DISPUTE_TRANSITION'))
check('a resolution needs resolved_at', (await err(() => app`update seller_disputes set status = 'written_off' where id = ${d2}`)).startsWith('23514'))
check('lost -> written_off with resolved_at', (await err(() => app`update seller_disputes set status = 'written_off', note = 'Seller closed', resolved_at = now() where id = ${d2}`)) === 'ok')

// ---------- table rules ----------
const base = { id: 'sdp_x', stripe_dispute_id: 'dp_X', stripe_charge_id: 'ch_dp1', order_id: 'ord_dp1', vendor_order_id: 'vo_dp1', shop_id: 'shp_dp1' }
const ins = (over: any) => { const r = { ...base, amount_cents: 10, transferred_cents: 10, recovery_cents: 10, status: 'open', ...over }
  return app`insert into seller_disputes (id, stripe_dispute_id, stripe_charge_id, order_id, vendor_order_id, shop_id, amount_cents, transferred_cents, recovery_cents, status)
    values (${r.id}, ${r.stripe_dispute_id}, ${r.stripe_charge_id}, ${r.order_id}, ${r.vendor_order_id}, ${r.shop_id}, ${r.amount_cents}, ${r.transferred_cents}, ${r.recovery_cents}, ${r.status})` }
check('recovery cannot exceed what was transferred', (await err(() => ins({ recovery_cents: 11, amount_cents: 20 }))).startsWith('23514'))
check('negative amounts are refused', (await err(() => ins({ amount_cents: -1, recovery_cents: 0 }))).startsWith('23514'))
check('a row cannot start resolved', (await err(() => ins({ status: 'recovered' }))).startsWith('23514'))
check('bad Stripe ids are refused', (await err(() => ins({ stripe_dispute_id: 'evil' }))).startsWith('23514'))
check('one row per dispute and shop order', (await err(() => ins({ id: 'sdp_dup', stripe_dispute_id: 'dp_IT1' }))).startsWith('23505'))
check('amounts are immutable', (await err(() => su`update voxbazaar.seller_disputes set recovery_cents = 0 where id = ${d1}`)).includes('VBX_DISPUTE_IMMUTABLE'))

// ---------- privileges ----------
check('vb_app cannot change amounts (column grants)', (await err(() => app`update seller_disputes set amount_cents = 1 where id = ${d1}`)).startsWith('42501'))
check('vb_app cannot move a row to another shop', (await err(() => app`update seller_disputes set shop_id = 'shp_dp2' where id = ${d1}`)).startsWith('42501'))
check('vb_app cannot delete disputes', (await err(() => app`delete from seller_disputes where id = ${d1}`)).startsWith('42501'))
check('vb_app cannot write the history', (await err(() => app`insert into seller_dispute_history (seller_dispute_id, to_status) values (${d1}, 'lost')`)).startsWith('42501'))
const anon = (await su`select count(*)::int as n from information_schema.role_table_grants where table_schema = 'voxbazaar' and grantee in ('PUBLIC', 'anon', 'authenticated') and table_name in ('seller_disputes', 'seller_dispute_history')`)[0].n
check('no grants to PUBLIC, anon or authenticated', anon === 0, anon)
const fns = (await su`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'voxbazaar' and p.proname in ('seller_disputes_check', 'seller_disputes_record') and has_function_privilege('vb_app', p.oid, 'EXECUTE')`)[0].n
check('vb_app cannot call the trigger functions', fns === 0, fns)

console.log(`disputes integration: ${passed} passed, ${failed} failed`)
await app.close(); await su.close()
process.exit(failed ? 1 : 0)
