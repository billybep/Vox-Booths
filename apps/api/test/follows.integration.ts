// Follows and Bazaar Day reminders (routes/follows.ts, lib/follow-store.ts, lib/reminder-sender.ts) against a real
// database at migration 0018, connected as vb_app with the app's own search_path, exactly as the deployed API connects.
// Proves the SQL, the 0018 privileges, that drafts stay hidden (0015 RLS) and that each reminder is emailed at most once
// even with two senders running at the same time. Runs ONLY on the disposable cluster that
// docs/database/audit/tools/verify-follows.sh creates (it checks cluster_name = 'vbx-follows-verify'). Not discovered by `bun test`.
import { SQL } from 'bun'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { followRoutes } from '../src/routes/follows'
import { createFollowStore } from '../src/lib/follow-store'
import { createBazaarStore } from '../src/lib/bazaar-store'
import { sendDueReminders } from '../src/lib/reminder-sender'
import { dashboardExtras } from '../src/lib/seller-onboarding'
import { shopBazaarDays } from '../src/lib/shop-bazaar-days'
import { readStoreHours, storeHoursStatus, validateStoreHours } from '../src/lib/store-hours'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 6, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }
const sqlstate = async (fn: () => Promise<unknown>) => { try { await fn(); return 'ok' } catch (e: any) { return String(e?.errno ?? e?.code) } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-follows-verify') throw new Error('not the disposable follows-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v)

// Fixtures (superuser): two approved shops, one pending shop, two buyers. Staff: the seeded super admin.
const HASH = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
for (const s of ['s1', 's2', 'sp', 'b1', 'b2']) {
  await su`insert into voxbazaar.users (id, email, password_hash, full_name) values (${'usr_' + s}, ${s + '@example.test'}, ${HASH}, ${'Member ' + s}) on conflict (id) do nothing`
  if (s.startsWith('s')) await su`insert into voxbazaar.shops (id, slug, owner_id, name, city, state, status) values (${'shp_' + s}, ${s + '-shop'}, ${'usr_' + s}, ${'Shop ' + s}, 'Richmond', 'VA', ${s === 'sp' ? 'pending' : 'approved'}) on conflict (id) do nothing`
}
const [{ id: STAFF }] = await su`select id from voxbazaar.users where staff_role = 'super_admin' and status = 'active' order by id limit 1`

// Bazaar Days through the real Bazaar Day store (staff actor), and a booth for shop s1 (seller actor).
const bazaar = createBazaarStore(app)
const run = Date.now().toString(36)
async function day(slug: string, startsInMs: number, publish = true) {
  const id = `bzd_${slug.replace(/-/g, '')}${run}`.slice(0, 60)
  const starts = new Date(Date.now() + startsInMs)
  await bazaar.transaction({ kind: 'staff', id: STAFF }, async (tx) => {
    await tx.insertDay(id, { slug: `${slug}-${run}`, name: `Day ${slug}`, theme: 'Clay', starts_at: starts, ends_at: new Date(starts.getTime() + 8 * 3600e3),
      time_zone: 'America/New_York', capacity: 5, claim_closes_at: starts, description: '' } as any, await tx.hasDetails())
    if (publish) await tx.setStatus(id, 'published')
  })
  return { id, slug: `${slug}-${run}` }
}
const SOON = await day('soon', 10 * 60e3)            // starts in 10 minutes: the "starting" reminder is due
const TOMORROW = await day('tomorrow', 20 * 3600e3)  // starts in 20 hours: the "day before" reminder is due
const DRAFT = await day('draft', 5 * 86400e3, false)
await bazaar.transaction({ kind: 'seller', id: 'usr_s1' }, (tx) => tx.claim(SOON.id, 'shp_s1'))

const r = new Router()
followRoutes(r, {
  store: createFollowStore(app), now: () => new Date(), webUrl: 'https://voxbooths.test',
  async currentUser(ctx) { const id = ctx.req.headers.get('x-test-user'); return id ? { id } : null },
  async requireUser(ctx) { const id = ctx.req.headers.get('x-test-user'); if (!id) throw new ApiError(401, 'UNAUTHENTICATED', 'x'); return { id } },
})
async function call(method: string, path: string, user?: string) {
  const url = new URL('http://api.test' + path)
  const m = r.match(method, url.pathname)
  if (!m || m === 'method') return { status: 404, data: null as any, error: null as any }
  const ctx = { req: new Request(url, { method, headers: user ? { 'x-test-user': user } : {} }), url, params: m.params, query: url.searchParams, body: {}, ip: '127.0.0.1', cookies: {}, setCookie: [] } as Ctx
  try { const out: any = await m.handler(ctx); if (out instanceof Response) return { status: out.status, data: await out.text(), error: null }; return { status: 200, data: out?.__envelope ? out.data : out, error: null as any } }
  catch (e) { if (e instanceof ApiError) return { status: e.status, data: null as any, error: { code: e.code } }; return { status: 500, data: null as any, error: { code: 'UNHANDLED', message: String((e as any)?.message) } } }
}

// ---------- Follow ----------
{ const a = await call('PUT', '/api/shops/s1-shop/follow', 'usr_b1'), b = await call('PUT', '/api/shops/s1-shop/follow', 'usr_b1')
  check('follow is idempotent and counts the member once', a.data?.following === true && a.data?.followers === 1 && b.data?.followers === 1, [a, b]) }
await call('PUT', '/api/shops/s1-shop/follow', 'usr_b2')
check('a second member raises the count', (await call('GET', '/api/shops/s1-shop/follow')).data?.followers === 2)
check('a pending shop cannot be followed', (await call('PUT', '/api/shops/sp-shop/follow', 'usr_b1')).status === 404)
{ const f = await call('GET', '/api/me/following', 'usr_b1')
  const row = f.data?.[0]
  check('the member lists the followed shop with its next Bazaar Day booth', f.status === 200 && f.data.length === 1 && row.shop.slug === 's1-shop' && row.nextBazaarDay?.slug === SOON.slug && typeof row.openNow === 'boolean', f) }
await su`update voxbazaar.users set status = 'disabled' where id = 'usr_b2'`
check('a disabled member is not counted', (await call('GET', '/api/shops/s1-shop/follow')).data?.followers === 1)
await su`update voxbazaar.users set status = 'active' where id = 'usr_b2'`
{ const u = await call('DELETE', '/api/shops/s1-shop/follow', 'usr_b2')
  check('unfollow removes only the caller', u.data?.following === false && u.data?.followers === 1, u) }

// ---------- Reminders ----------
check('a draft Bazaar Day is invisible (RLS): 404', (await call('PUT', `/api/bazaar-days/${DRAFT.slug}/reminder`, 'usr_b1')).status === 404)
for (const d of [SOON, TOMORROW]) await call('PUT', `/api/bazaar-days/${d.slug}/reminder`, 'usr_b1')
await call('PUT', `/api/bazaar-days/${SOON.slug}/reminder`, 'usr_b2')
check('reminder state reads back', (await call('GET', `/api/bazaar-days/${SOON.id}/reminder`, 'usr_b1')).data?.reminded === true)
{ const l = await call('GET', '/api/me/reminders', 'usr_b1')
  check('the member lists upcoming reminders, soonest first', l.data?.map((d: any) => d.slug).join() === [SOON.slug, TOMORROW.slug].join(), l) }
{ const c = await call('GET', `/api/bazaar-days/${SOON.slug}/calendar.ics`)
  check('the calendar file comes from the real row', c.status === 200 && String(c.data).includes(`UID:${SOON.id}@voxbooths.com`), c) }

// ---------- vb_app privileges (0018) ----------
check('vb_app cannot update a follow', await sqlstate(() => app`update shop_follows set created_at = now() where user_id = 'usr_b1'`) === '42501')
check('vb_app cannot choose created_at on insert', await sqlstate(() => app`insert into bazaar_reminders (user_id, event_id, created_at) values ('usr_b2', ${TOMORROW.id}, now())`) === '42501')
check('vb_app cannot change who a reminder is for', await sqlstate(() => app`update bazaar_reminders set user_id = 'usr_b2' where user_id = 'usr_b1'`) === '42501')
check('vb_app cannot truncate', await sqlstate(() => app`truncate shop_follows`) === '42501')
check('an unknown shop is a foreign key error', await sqlstate(() => app`insert into shop_follows (user_id, shop_id) values ('usr_b1', 'shp_nope')`) === '23503')

// ---------- Sender ----------
// The "day before" email goes only to reminders set at least 24 h ahead: backdate usr_b1's.
await su`update voxbazaar.bazaar_reminders set created_at = now() - interval '2 days' where user_id = 'usr_b1' and event_id = ${TOMORROW.id}`
const mails: { to: string; subject: string; html: string }[] = []
const send = async (to: string, subject: string, html: string) => { mails.push({ to, subject, html }) }
const [r1, r2] = await Promise.all([sendDueReminders(app, { webUrl: 'https://voxbooths.test', send }), sendDueReminders(app, { webUrl: 'https://voxbooths.test', send })])
check('two concurrent senders send each due reminder once (3 emails)', r1.sent + r2.sent === 3 && mails.length === 3, { r1, r2, subjects: mails.map((m) => m.subject) })
{ const b1 = mails.filter((m) => m.to === 'b1@example.test')
  check('the member gets the starting email for the day starting soon, naming the followed maker with a booth',
    b1.some((m) => m.subject === `Day soon is starting now` && m.html.includes('/shop/s1-shop')), b1.map((m) => m.subject))
  check('and the day-before email for tomorrow', b1.some((m) => m.subject === 'Day tomorrow is tomorrow'), b1.map((m) => m.subject))
  check('usr_b2 (no follow left) gets the starting email without makers', mails.some((m) => m.to === 'b2@example.test' && !m.html.includes('Makers you follow'))) }
{ const again = await sendDueReminders(app, { webUrl: 'https://voxbooths.test', send })
  check('a later run sends nothing again', again.sent === 0 && mails.length === 3, again) }
{ const [row] = await su`select starting_sent_at, day_before_sent_at from voxbazaar.bazaar_reminders where user_id = 'usr_b1' and event_id = ${SOON.id}`
  check('the starting stamp is set (and no day-before email for a day set 10 minutes ahead)', !!row.starting_sent_at && row.day_before_sent_at === null, row) }
{ const d = await call('DELETE', `/api/bazaar-days/${TOMORROW.slug}/reminder`, 'usr_b1')
  check('cancelling a reminder works', d.data?.reminded === false && (await call('GET', '/api/me/reminders', 'usr_b1')).data.length === 1, d) }

// ---------- My Shop Dashboard: checklist, today and followers (lib/seller-onboarding.ts) as vb_app, no actor ----------
{ const [s1] = await app`select * from shops where id = 'shp_s1'`, [s2] = await app`select * from shops where id = 'shp_s2'`
  const a = await dashboardExtras(app as any, s1, [], 'not_started', 'not_connected')
  check('dashboard: the next published Bazaar Day, with the shop\'s booth claimed', a.today.nextBazaarDay?.slug === SOON.slug && a.today.nextBazaarDay?.boothClaimed === true, a.today)
  check('dashboard: the Bazaar Day step is done and followers count active members', a.onboarding.steps.find((x: any) => x.key === 'bazaarDay')?.done === true && a.followers?.total === 1 && a.followers?.new30d === 1, a)
  const b = await dashboardExtras(app as any, s2, [], 'submitted', 'active')
  check('dashboard: another shop sees no booth of its own, an open Bazaar Day step and no followers',
    b.today.nextBazaarDay?.boothClaimed === false && b.onboarding.steps.find((x: any) => x.key === 'bazaarDay')?.done === false && b.followers?.total === 0 && b.onboarding.done === 2, b)
  await su`update voxbazaar.users set status = 'disabled' where id = 'usr_b1'`
  check('dashboard: a disabled follower is not counted', (await dashboardExtras(app as any, s1, [], undefined, undefined)).followers?.total === 0)
  await su`update voxbazaar.users set status = 'active' where id = 'usr_b1'` }
// ---------- Your Booth › Bazaar Days (lib/shop-bazaar-days.ts) as vb_app, no actor ----------
{ await bazaar.transaction({ kind: 'seller', id: 'usr_s1' }, (tx) => tx.claim(TOMORROW.id, 'shp_s1'))
  const days = await shopBazaarDays(app as any, 'shp_s1')
  check('booth Bazaar Days: the published days with this shop\'s claimed booth, soonest first', days.map((d: any) => d.slug).join() === [SOON.slug, TOMORROW.slug].join() && days[0].phase === 'upcoming', days)
  check('booth Bazaar Days: a shop without a booth has none', (await shopBazaarDays(app as any, 'shp_s2')).length === 0)
  check('booth Bazaar Days: a day that has ended is left out', (await shopBazaarDays(app as any, 'shp_s1', new Date(Date.now() + 2 * 86400e3))).length === 0) }

// ---------- Store hours days off: stored in shops.store_hours by vb_app, within 0017's shape check ----------
{ const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const v = validateStoreHours({ timeZone: 'America/New_York', weekly: [{ day: 1, opens: '10:00', closes: '12:00' }], closures: [{ start: today, end: today, note: 'Holiday' }] }) as any
  check('days off validate', !!v.value && v.value.closures.length === 1, v)
  const st = await sqlstate(() => app`update shops set store_hours = ${v.value} where id = 'shp_s2'`)
  check('vb_app stores days off within the 0017 check', st === 'ok', st)
  const [row] = await app`select store_hours from shops where id = 'shp_s2'`
  const h = readStoreHours(row.store_hours)
  check('days off read back and close the booth today', h.closures?.[0]?.note === 'Holiday' && storeHoursStatus(h).closedToday?.until === today, h) }

console.log(`\n${passed} passed, ${failed} failed`)
await app.close(); await su.close()
process.exit(failed ? 1 : 0)
