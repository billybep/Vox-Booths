// Migration 0023 (seller subscriptions) and lib/subscriptions.ts's SQL store against a DISPOSABLE cluster, as vb_app.
// Run by docs/database/audit/tools/verify-subscriptions.sh; refuses any other cluster.
import { SQL } from 'bun'
import { createSubscriptionStore, type StripeSubscriptionSnapshot } from '../src/lib/subscriptions'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 4, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }
const err = async (fn: () => Promise<unknown>) => { try { await fn(); return 'ok' } catch (e: any) { return `${e?.errno ?? e?.code} ${String(e?.message ?? '').split(':')[0]}` } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-subscriptions-verify') throw new Error('not the disposable subscriptions-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v)

const HASH = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
for (const id of ['s1', 's2', 's3']) await su`insert into voxbazaar.users (id, email, password_hash, full_name) values (${'usr_' + id}, ${id + '@example.test'}, ${HASH}, ${'User ' + id})`
await su`insert into voxbazaar.shops (id, slug, owner_id, name, city, state, status) values ('shp_1', 'one', 'usr_s1', 'One', 'Austin', 'TX', 'approved'),
  ('shp_2', 'two', 'usr_s2', 'Two', 'Austin', 'TX', 'approved'), ('shp_3', 'three', 'usr_s3', 'Three', 'Austin', 'TX', 'approved')`
const row = async (shop: string) => (await su`select * from voxbazaar.shop_subscriptions where shop_id = ${shop}`)[0]
const history = async (shop: string) => (await su`select string_agg(coalesce(from_status, '-') || '>' || to_status || ':' || plan, ',' order by id) as h from voxbazaar.shop_subscription_history where shop_id = ${shop}`)[0].h
const snap = (over: Partial<StripeSubscriptionSnapshot> = {}): StripeSubscriptionSnapshot => ({ subscriptionId: 'sub_A1', customerId: 'cus_A1', status: 'active', priceCents: 1999,
  currentPeriodEnd: new Date('2027-01-15T00:00:00Z'), cancelAtPeriodEnd: false, livemode: false, eventAt: new Date('2026-12-15T10:00:00Z'), ...over })
const st = createSubscriptionStore(app)

// ---------- the store, as the API uses it ----------
await st.chooseStarter('shp_3')
check('Starter: a row with the choice and no Stripe ids', (await row('shp_3')).plan === 'starter' && (await row('shp_3')).starter_chosen_at !== null && (await row('shp_3')).status === 'none')
const first = (await row('shp_3')).starter_chosen_at
await st.chooseStarter('shp_3')
check('choosing Starter again keeps the first time', +new Date((await row('shp_3')).starter_chosen_at) === +new Date(first))
check('linkCustomer stores the customer once', (await st.linkCustomer('shp_1', 'cus_A1')) === 'cus_A1' && (await st.linkCustomer('shp_1', 'cus_OTHER')) === 'cus_A1')
check('byCustomer finds the shop', (await st.byCustomer('cus_A1'))?.shop_id === 'shp_1' && (await st.byCustomer('cus_none')) === null)
check('apply: active makes the shop Premium', (await st.apply('shp_1', snap())) === true && (await row('shp_1')).plan === 'premium' && (await row('shp_1')).price_cents === 1999)
check('apply: an older event is stale and changes nothing', (await st.apply('shp_1', snap({ status: 'past_due', eventAt: new Date('2026-12-15T09:00:00Z') }))) === false && (await row('shp_1')).status === 'active')
check('apply: past_due keeps Premium', (await st.apply('shp_1', snap({ status: 'past_due', eventAt: new Date('2026-12-16T00:00:00Z') }))) && (await row('shp_1')).plan === 'premium')
check('apply: canceled moves to Starter', (await st.apply('shp_1', snap({ status: 'canceled', eventAt: new Date('2026-12-17T00:00:00Z') }))) && (await row('shp_1')).plan === 'starter')
check('a canceled subscription cannot come back under the same id', (await err(() => st.apply('shp_1', snap({ status: 'active', eventAt: new Date('2026-12-18T00:00:00Z') })))).includes('VBX_SUBSCRIPTION_ENDED'))
check('a new subscription after a cancellation is accepted', (await st.apply('shp_1', snap({ subscriptionId: 'sub_A2', status: 'active', eventAt: new Date('2026-12-19T00:00:00Z') }))) && (await row('shp_1')).stripe_subscription_id === 'sub_A2')
check('a late event for the old, canceled subscription cannot end the new one', (await st.apply('shp_1', snap({ subscriptionId: 'sub_A1', status: 'canceled', eventAt: new Date('2026-12-20T00:00:00Z') }))) === false && (await row('shp_1')).status === 'active')
check('history records each status change', (await history('shp_1')) === '->none:starter,none>active:premium,active>past_due:premium,past_due>canceled:starter,canceled>active:premium', await history('shp_1'))
check('apply for a shop without a row does nothing', (await st.apply('shp_2', snap({ customerId: 'cus_B' }))) === false && (await row('shp_2')) === undefined)

// ---------- table rules ----------
check('a subscription needs a customer', (await err(() => app`insert into shop_subscriptions (shop_id, plan) values ('shp_2', 'premium')`)) === 'ok'
  && (await err(() => app`update shop_subscriptions set stripe_subscription_id = 'sub_X', status = 'active' where shop_id = 'shp_2'`)).startsWith('23514'))
check('status none only without a subscription id', (await err(() => app`update shop_subscriptions set status = 'active' where shop_id = 'shp_2'`)).startsWith('23514'))
check('bad Stripe ids are refused', (await err(() => app`update shop_subscriptions set stripe_customer_id = 'cust_1' where shop_id = 'shp_2'`)).startsWith('23514'))
check('an unknown plan is refused', (await err(() => app`update shop_subscriptions set plan = 'gold' where shop_id = 'shp_2'`)).startsWith('23514'))
check('a negative price is refused', (await err(() => app`update shop_subscriptions set price_cents = -1 where shop_id = 'shp_2'`)).startsWith('23514'))
check('the customer cannot be swapped once set', (await err(() => app`update shop_subscriptions set stripe_customer_id = 'cus_Z' where shop_id = 'shp_1'`)).includes('VBX_SUBSCRIPTION_CUSTOMER_IMMUTABLE'))
check('one customer belongs to one shop', (await err(() => app`update shop_subscriptions set stripe_customer_id = 'cus_A1' where shop_id = 'shp_2'`)).startsWith('23505'))
check('last_event_at only moves forward', (await err(() => app`update shop_subscriptions set last_event_at = '2020-01-01' where shop_id = 'shp_1'`)).includes('VBX_SUBSCRIPTION_STALE_EVENT'))

// ---------- privileges ----------
check('vb_app cannot move a row to another shop', (await err(() => app`update shop_subscriptions set shop_id = 'shp_3' where shop_id = 'shp_1'`)).startsWith('42501'))
check('vb_app cannot write the history', (await err(() => app`insert into shop_subscription_history (shop_id, to_status, plan) values ('shp_1', 'active', 'premium')`)).startsWith('42501'))
check('vb_app cannot delete subscriptions', (await err(() => app`delete from shop_subscriptions where shop_id = 'shp_3'`)).startsWith('42501'))
const anon = (await su`select count(*)::int as n from information_schema.role_table_grants where table_schema = 'voxbazaar' and grantee in ('PUBLIC', 'anon', 'authenticated') and table_name in ('shop_subscriptions', 'shop_subscription_history')`)[0].n
check('no grants to PUBLIC, anon or authenticated', anon === 0, anon)
const fns = (await su`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'voxbazaar' and p.proname in ('shop_subscriptions_check', 'shop_subscriptions_record') and has_function_privilege('vb_app', p.oid, 'EXECUTE')`)[0].n
check('vb_app cannot call the trigger functions', fns === 0, fns)

console.log(`subscriptions integration: ${passed} passed, ${failed} failed`)
await app.close(); await su.close()
process.exit(failed ? 1 : 0)
