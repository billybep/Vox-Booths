// Bazaar Day API (routes/bazaar-days.ts + lib/bazaar-store.ts) against a real database at migration 0016, connected as
// vb_app with the app's own search_path, exactly as the deployed API connects. Proves the SQL, the transaction-local
// actor, row level security as seen through the API, the error mapping of real VBX_* refusals and the quota under
// concurrent claims. Runs ONLY on the disposable cluster that docs/database/audit/tools/verify-bazaar-day-api.sh creates
// (it checks cluster_name = 'vbx-bazaar-verify'). Not discovered by `bun test`.
import { SQL } from 'bun'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { bazaarDayRoutes, type BazaarDeps } from '../src/routes/bazaar-days'
import { createBazaarStore } from '../src/lib/bazaar-store'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 6, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-bazaar-verify') throw new Error('not the disposable bazaar-verify cluster; refusing')
const [{ ver }] = await su`select version() as ver`
console.log('server :: ' + ver)

// Fixtures (superuser): approved sellers s1..s4, one pending seller, one buyer. Staff: the seeded super admin.
const H = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
for (const s of ['a1', 'a2', 'a3', 'a4', 'apend', 'abuyer']) {
  await su`insert into voxbazaar.users (id, email, password_hash, full_name) values (${'usr_' + s}, ${s + '@example.test'}, ${H}, ${'Member ' + s}) on conflict (id) do nothing`
  if (s !== 'abuyer') await su`insert into voxbazaar.shops (id, slug, owner_id, name, city, state, status) values (${'shp_' + s}, ${s + '-shop'}, ${'usr_' + s}, ${'Shop ' + s}, 'Richmond', 'VA', ${s === 'apend' ? 'pending' : 'approved'}) on conflict (id) do nothing`
}
const [{ id: STAFF, email: STAFF_EMAIL }] = await su`select id, email from voxbazaar.users where staff_role = 'super_admin' and status = 'active' order by id limit 1`

let seq = 0
const deps: BazaarDeps = {
  store: createBazaarStore(app),
  async requireSeller(ctx) {
    const who = ctx.req.headers.get('x-test-user')
    if (!who) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.')
    const [u] = await su`select shop_id from voxbazaar.users where id = ${who}`
    const [s] = await su`select id from voxbazaar.shops where owner_id = ${who}`
    if (!s) throw new ApiError(403, 'FORBIDDEN', 'This area is for sellers.')
    return { id: who, shopId: s.id ?? u?.shop_id }
  },
  async requireStaff(ctx) {
    if (ctx.req.headers.get('x-test-user') !== STAFF) throw new ApiError(403, 'FORBIDDEN', 'no')
    return { id: STAFF, email: STAFF_EMAIL }
  },
  newId: () => `bzd_api${Date.now().toString(36)}${++seq}`,
  now: () => new Date(),
}
const r = new Router()
bazaarDayRoutes(r, deps)
async function call(method: string, path: string, opts: { user?: string; body?: unknown } = {}) {
  const url = new URL('http://api.test' + path)
  const m = r.match(method, url.pathname)
  if (!m || m === 'method') return { status: 404, data: null as any, error: null as any }
  const ctx = { req: new Request(url, { method, headers: opts.user ? { 'x-test-user': opts.user } : {} }), url, params: m.params, query: url.searchParams, body: opts.body, ip: '127.0.0.1', cookies: {}, setCookie: [] } as Ctx
  try { const out: any = await m.handler(ctx); return { status: 200, data: out?.__envelope ? out.data : out, meta: out?.meta, error: null as any } }
  catch (e) { if (e instanceof ApiError) return { status: e.status, data: null as any, error: { code: e.code, details: e.details } }; return { status: 500, data: null as any, error: { code: 'UNHANDLED', message: String((e as any)?.message) } } }
}

const at = (days: number) => new Date(Date.now() + days * 86400e3).toISOString()
const body = (slug: string, over: Record<string, unknown> = {}) => ({ name: 'API Bazaar Day', slug, theme: 'Clay', startsAt: at(10), endsAt: at(10.25), timeZone: 'America/New_York', capacity: 2, claimClosesAt: at(8), ...over })
const run = Date.now().toString(36)

// ---------- Marketplace Admin ----------
const created = await call('POST', '/api/admin/bazaar-days', { user: STAFF, body: body('api-day-' + run) })
check('staff creates a draft through the API (vbx.actor = session staff)', created.status === 200 && created.data?.status === 'draft' && created.data?.createdBy === STAFF, created)
const ID = created.data?.id as string
{ const [h] = await su`select actor, actor_type, to_status from voxbazaar.bazaar_event_status_history where event_id = ${ID} order by id limit 1`
  check('the history row records the staff actor from the transaction', h?.actor === STAFF && h?.actor_type === 'staff' && h?.to_status === 'draft', h) }
{ const [a] = await su`select action from voxbazaar.audit_log where action like ${'%' + ID + '%'} order by id desc limit 1`
  check('the create is in the audit log', !!a, a) }

const dup = await call('POST', '/api/admin/bazaar-days', { user: STAFF, body: body('api-day-' + run) })
check('a taken slug is a 422 slug field error (real unique violation)', dup.status === 422 && dup.error?.details?.[0]?.field === 'slug', dup)

const tz = await call('POST', '/api/admin/bazaar-days', { user: STAFF, body: body('api-tz-' + run, { timeZone: 'Mars/Olympus' }) })
check('an unknown time zone is a 422 timeZone field error (pg_timezone_names)', tz.status === 422 && tz.error?.details?.[0]?.field === 'timeZone', tz)

check('a draft is invisible on the public detail route (RLS)', (await call('GET', '/api/bazaar-days/api-day-' + run)).status === 404)
check('a draft is not claimable by a seller (invisible: 404)', (await call('POST', `/api/bazaar-days/${ID}/booths`, { user: 'usr_a1' })).status === 404)
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' }).format(new Date(at(10))).slice(0, 7)
{ const list = await call('GET', `/api/admin/bazaar-days?month=${month}&status=draft`, { user: STAFF })
  check('staff list shows the draft (RLS with a staff actor)', list.status === 200 && list.data.some((d: any) => d.id === ID), list) }

// 0020 (description, cancel_reason) may or may not be applied: VBX_STOP_AT=0019 runs this file before it.
const [{ has0020 }] = await su`select exists(select 1 from information_schema.columns where table_schema = 'voxbazaar' and table_name = 'bazaar_events' and column_name = 'cancel_reason') as has0020`
const DESC = has0020 ? 'Clay and glaze demos all day.' : ''
if (!has0020) { const early = await call('PUT', `/api/admin/bazaar-days/${ID}`, { user: STAFF, body: body('api-day-' + run, { description: 'Too early' }) })
  check('before 0020 a description is 503 BAZAAR_DETAILS_UNAVAILABLE', early.status === 503 && early.error?.code === 'BAZAAR_DETAILS_UNAVAILABLE', early) }
const edited = await call('PUT', `/api/admin/bazaar-days/${ID}`, { user: STAFF, body: body('api-day-' + run, { name: 'API Bazaar Day (edited)', capacity: 3, description: DESC }) })
check('staff edits a draft', edited.status === 200 && edited.data.name === 'API Bazaar Day (edited)' && edited.data.capacity === 3, edited)
check(has0020 ? 'the description is stored as vb_app (0020 column grant)' : 'before 0020 the description reads as empty', edited.data?.description === DESC, edited)
const pub = await call('PATCH', `/api/admin/bazaar-days/${ID}`, { user: STAFF, body: { status: 'published' } })
check('staff publishes', pub.status === 200 && pub.data.status === 'published', pub)
const slug = await call('PUT', `/api/admin/bazaar-days/${ID}`, { user: STAFF, body: body('renamed-' + run, { capacity: 3 }) })
check('the slug is locked after publish (VBX_SLUG_LOCKED -> 422 slug)', slug.status === 422 && slug.error?.details?.[0]?.field === 'slug', slug)
const back = await call('PATCH', `/api/admin/bazaar-days/${ID}`, { user: STAFF, body: { status: 'published' } })
check('published -> published is a 409 CONFLICT (VBX_INVALID_TRANSITION)', back.status === 409 && back.error?.code === 'CONFLICT', back)

// ---------- Public ----------
{ const d = await call('GET', '/api/bazaar-days/api-day-' + run)
  check('the published day is public by slug, with booths and without createdBy', d.status === 200 && Array.isArray(d.data.booths) && d.data.createdBy === undefined, d)
  check('the public detail shows the description but no cancelReason', d.data.description === DESC && !('cancelReason' in d.data), d)
  const l = await call('GET', `/api/bazaar-days?month=${month}`)
  check('the public month list includes it', l.status === 200 && l.data.some((x: any) => x.id === ID) && l.meta?.month === month, l) }

// ---------- Seller: claim, quota, withdraw, re-claim ----------
const c1 = await call('POST', `/api/bazaar-days/${ID}/booths`, { user: 'usr_a1' })
check('a seller claims for their own shop', c1.status === 200 && c1.data.status === 'claimed' && c1.data.id === 'shp_a1' && c1.data.bazaarDay.id === ID, c1)
{ const [h] = await su`select actor, actor_type from voxbazaar.event_booth_status_history where event_id = ${ID} and shop_id = 'shp_a1' order by id desc limit 1`
  check('the booth history records the seller actor', h?.actor === 'usr_a1' && h?.actor_type === 'seller', h) }
const c1b = await call('POST', `/api/bazaar-days/${ID}/booths`, { user: 'usr_a1' })
check('claiming twice is 409 BOOTH_ALREADY_CLAIMED', c1b.status === 409 && c1b.error?.code === 'BOOTH_ALREADY_CLAIMED', c1b)
const pend = await call('POST', `/api/bazaar-days/${ID}/booths`, { user: 'usr_apend' })
check('a pending shop is 403 SHOP_NOT_APPROVED', pend.status === 403 && pend.error?.code === 'SHOP_NOT_APPROVED', pend)
check('a buyer is 403 (no shop)', (await call('POST', `/api/bazaar-days/${ID}/booths`, { user: 'usr_abuyer' })).status === 403)

// Two sellers race for the last two places of a capacity-3 day that already has one: exactly the capacity is filled,
// and the third concurrent claim is BAZAAR_FULL.
const race = await Promise.all(['usr_a2', 'usr_a3', 'usr_a4'].map((u) => call('POST', `/api/bazaar-days/${ID}/booths`, { user: u })))
const won = race.filter((x) => x.status === 200).length, full = race.filter((x) => x.error?.code === 'BAZAAR_FULL').length
check('concurrent claims never exceed capacity (2 win, 1 BAZAAR_FULL)', won === 2 && full === 1, race.map((x) => x.status + ':' + (x.error?.code ?? 'ok')))
{ const [{ n }] = await su`select count(*)::int as n from voxbazaar.event_booths where event_id = ${ID} and status = 'claimed'`
  check('the database holds exactly 3 claimed booths', n === 3, n) }

const cap = await call('PUT', `/api/admin/bazaar-days/${ID}`, { user: STAFF, body: body('api-day-' + run, { capacity: 2 }) })
check('capacity below the claimed booths is a 422 capacity error (VBX_CAPACITY_BELOW_CLAIMED)', cap.status === 422 && cap.error?.details?.[0]?.field === 'capacity', cap)

const loser = race.findIndex((x) => x.status !== 200), loserUser = ['usr_a2', 'usr_a3', 'usr_a4'][loser]
const w = await call('DELETE', `/api/bazaar-days/${ID}/booths/mine`, { user: 'usr_a1' })
check('a seller withdraws their own booth', w.status === 200 && w.data.status === 'withdrawn', w)
check('the freed place can be claimed by the seller who lost the race', (await call('POST', `/api/bazaar-days/${ID}/booths`, { user: loserUser })).status === 200)
check('withdrawing again is 404 (VBX_NOT_CLAIMED)', (await call('DELETE', `/api/bazaar-days/${ID}/booths/mine`, { user: 'usr_a1' })).status === 404)
{ const mine = await call('GET', '/api/me/bazaar-booths', { user: 'usr_a1' })
  check('a seller sees their own withdrawn booth (RLS: own shop)', mine.status === 200 && mine.data.some((b: any) => b.bazaarDayId === ID && b.status === 'withdrawn'), mine) }
{ const booths = await call('GET', `/api/admin/bazaar-days/${ID}/booths`, { user: STAFF })
  const a1 = booths.data?.find((b: any) => b.shopId === 'shp_a1')
  check('staff see every booth, with withdrawnAt from the history', booths.status === 200 && booths.data.length === 4 && a1?.status === 'withdrawn' && !!a1?.withdrawnAt, booths)
  const pub2 = await call('GET', '/api/bazaar-days/' + ID)
  check('the public detail lists only claimed booths, public shop fields only', pub2.data.booths.length === 3 && Object.keys(pub2.data.booths[0]).sort().join() === 'city,logo,shopName,shopSlug,state', pub2.data.booths) }

// ---------- Deadlines and cancel ----------
const closed = await call('POST', '/api/admin/bazaar-days', { user: STAFF, body: body('api-closed-' + run) })
await call('PATCH', `/api/admin/bazaar-days/${closed.data.id}`, { user: STAFF, body: { status: 'published' } })
await su`alter table voxbazaar.bazaar_events disable trigger bazaar_events_guard`
await su`update voxbazaar.bazaar_events set claim_closes_at = now() - interval '1 minute' where id = ${closed.data.id}`
await su`alter table voxbazaar.bazaar_events enable trigger bazaar_events_guard`
const late = await call('POST', `/api/bazaar-days/${closed.data.id}/booths`, { user: 'usr_a1' })
check('after the deadline a claim is 409 CLAIMING_CLOSED', late.status === 409 && late.error?.code === 'CLAIMING_CLOSED', late)

const cancel = await call('PATCH', `/api/admin/bazaar-days/${closed.data.id}`, { user: STAFF, body: { status: 'cancelled', reason: 'Venue closed' } })
check('staff cancel with a reason', cancel.status === 200 && cancel.data.status === 'cancelled', cancel)
if (has0020) {
  check('the cancel reason is stored on the day (0020) and shown to staff', cancel.data.cancelReason === 'Venue closed', cancel)
  const [r] = await su`select cancel_reason from voxbazaar.bazaar_events where id = ${closed.data.id}`
  check('cancel_reason is written in the same update as the status', r?.cancel_reason === 'Venue closed', r)
} else check('before 0020 cancelReason is null (the reason is only in the audit log)', cancel.data.cancelReason === null, cancel)
{ const [a] = await su`select action from voxbazaar.audit_log where action like ${'%cancelled%' + closed.data.id + '%'} order by id desc limit 1`
  check('the cancel reason is in the audit log', !!a && String(a.action).includes('Venue closed'), a) }
const onCancelled = await call('POST', `/api/bazaar-days/${closed.data.id}/booths`, { user: 'usr_a1' })
check('a cancelled day is 409 BAZAAR_NOT_PUBLISHED', onCancelled.status === 409 && onCancelled.error?.code === 'BAZAAR_NOT_PUBLISHED', onCancelled)
const editCancelled = await call('PUT', `/api/admin/bazaar-days/${closed.data.id}`, { user: STAFF, body: body('api-closed-' + run) })
check('a cancelled day cannot be edited (409 CONFLICT)', editCancelled.status === 409 && editCancelled.error?.code === 'CONFLICT', editCancelled)

const next = await call('GET', '/api/bazaar-days/next')
check('next returns a published, not ended day', next.status === 200 && next.data.status === 'published' && Date.parse(next.data.endsAt) > Date.now(), next)

// Booth removal by staff is not possible in 0016; the API says so.
const remove = await call('PATCH', `/api/admin/bazaar-days/${ID}/booths/shp_a2`, { user: STAFF, body: { status: 'withdrawn', reason: 'x' } })
check('booth removal by staff answers 409 NOT_SUPPORTED', remove.status === 409 && remove.error?.code === 'NOT_SUPPORTED', remove)

// No actor ever leaks between transactions on the pooled connections.
{ const [s] = await app`select coalesce(current_setting('vbx.actor', true), '') as a, coalesce(current_setting('vbx.actor_type', true), '') as t`
  check('no actor is left on a pooled connection after the API calls', s.a === '' && s.t === '', s) }

console.log(`RESULT ${failed ? 'FAIL' : 'PASS'} passed=${passed} failed=${failed}`)
await app.close(); await su.close()
process.exit(failed ? 1 : 0)
