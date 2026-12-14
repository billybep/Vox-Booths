// Live booths, doorbell and web push (migration 0021; lib/live-store.ts) against a real database with every migration
// applied, connected as vb_app with the app's own search_path, exactly as the deployed API connects. Proves the SQL, the
// 0021 privileges and checks, the one-open-session index and the heartbeat grace window.
// Runs ONLY on the disposable cluster that docs/database/audit/tools/verify-live.sh creates (it checks
// cluster_name = 'vbx-live-verify'). Not discovered by `bun test`.
import { SQL } from 'bun'
import { createLiveStore, LIVE_GRACE_SECONDS } from '../src/lib/live-store'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 4, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }
const sqlstate = async (fn: () => Promise<unknown>) => { try { await fn(); return 'ok' } catch (e: any) { return String(e?.errno ?? e?.code) } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-live-verify') throw new Error('not the disposable live-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v)

const HASH = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
for (const [id, name] of [['s1', 'Sam Maker'], ['sp', 'Pat Pending'], ['b1', 'Ana Buyer'], ['b2', 'Cy Lee'], ['b3', 'Dee Gone']]) {
  await su`insert into voxbazaar.users (id, email, password_hash, full_name) values (${'usr_' + id}, ${id + '@example.test'}, ${HASH}, ${name})`
}
await su`insert into voxbazaar.shops (id, slug, owner_id, name, city, state, status) values ('shp_s1', 'clay', 'usr_s1', 'Clay & Co', 'Richmond', 'VA', 'approved'), ('shp_sp', 'pend', 'usr_sp', 'Pending', 'Richmond', 'VA', 'pending')`
await su`insert into voxbazaar.shop_follows (user_id, shop_id) values ('usr_b1', 'shp_s1'), ('usr_b2', 'shp_s1'), ('usr_b3', 'shp_s1'), ('usr_s1', 'shp_s1')`
await su`update voxbazaar.users set status = 'disabled' where id = 'usr_b3'`

const store = createLiveStore(app)
const P = (n: number) => 'B' + Buffer.alloc(64, n).toString('base64url').padEnd(86, 'A').slice(0, 86)
const A = Buffer.alloc(16, 1).toString('base64url')
const ep = (u: string, n = 1) => `https://push.example.test/${u}/${n}`
let now = new Date()

// ---------- push subscriptions ----------
for (const u of ['usr_b1', 'usr_b2', 'usr_b3', 'usr_s1']) await store.subscribe(u, ep(u), P(1), A)
check('vb_app subscribes members', (await su`select count(*)::int as n from voxbazaar.push_subscriptions`)[0].n === 4)
await store.subscribe('usr_b2', ep('usr_b1'), P(2), A)
{ const [r] = await su`select user_id, p256dh from voxbazaar.push_subscriptions where endpoint = ${ep('usr_b1')}`
  check('the same browser moves to the member who subscribed last (upsert)', r.user_id === 'usr_b2' && r.p256dh === P(2), r) }
await store.subscribe('usr_b1', ep('usr_b1'), P(1), A)
check('unsubscribe refuses another member’s row', (await store.unsubscribe('usr_b2', ep('usr_b1'))) === false)
check('a plain-http endpoint is refused by the check', (await sqlstate(() => app`insert into push_subscriptions (endpoint, user_id, p256dh, auth) values ('http://push.example.test/x', 'usr_b1', ${P(1)}, ${A})`)) === '23514')
check('vb_app cannot change a subscription’s endpoint', (await sqlstate(() => app`update push_subscriptions set endpoint = 'https://x.test/y' where user_id = 'usr_b1'`)) === '42501')
check('member subscriptions leave out disabled members', (await store.memberSubscriptions('usr_b3')).length === 0 && (await store.memberSubscriptions('usr_b1')).length === 1)
{ const f = (await store.followerSubscriptions('shp_s1')).map((s) => s.user_id).sort()
  check('follower subscriptions: active followers only, never the owner', f.join() === 'usr_b1,usr_b2', f) }
await store.markUsed([ep('usr_b1')], now)
check('markUsed stamps last_used_at', (await su`select last_used_at from voxbazaar.push_subscriptions where endpoint = ${ep('usr_b1')}`)[0].last_used_at !== null)
await store.dropSubscription(ep('usr_b3'))
check('a gone subscription is deleted', (await su`select count(*)::int as n from voxbazaar.push_subscriptions where user_id = 'usr_b3'`)[0].n === 0)

// ---------- live sessions ----------
const s1 = await store.startSession('shp_s1', 'live_1', 'booth-shp_s1-live_1', 'Glazing mugs', now)
check('a session starts', s1.id === 'live_1' && s1.ended_at === null && s1.title === 'Glazing mugs', s1)
const again = await store.startSession('shp_s1', 'live_2', 'booth-shp_s1-live_2', '', now)
check('starting again returns the open session', again.id === 'live_1' && (await su`select count(*)::int as n from voxbazaar.live_sessions`)[0].n === 1)
check('the index allows one open session per shop', (await sqlstate(() => su`insert into voxbazaar.live_sessions (id, shop_id, room) values ('live_x', 'shp_s1', 'room-x')`)) === '23505')
check('vb_app cannot rename a session after it starts', (await sqlstate(() => app`update live_sessions set title = 'x' where id = 'live_1'`)) === '42501')
check('the booth is live', (await store.liveSession('shp_s1', now))?.id === 'live_1')
await su`insert into voxbazaar.live_sessions (id, shop_id, room) values ('live_p', 'shp_sp', 'room-p')`
{ const b = await store.liveBooths(now, 10)
  check('live booths list approved shops only, with their public summary', b.length === 1 && b[0]!.shop.slug === 'clay' && b[0]!.session.id === 'live_1', b.map((x) => x.shop.slug)) }
check('the "live now" push is claimed once', (await store.claimNotify('live_1', now)) === true && (await store.claimNotify('live_1', now)) === false)
now = new Date(now.getTime() + 60_000)
check('a heartbeat keeps it live', (await store.heartbeat('shp_s1', now))?.id === 'live_1')
now = new Date(now.getTime() + (LIVE_GRACE_SECONDS + 5) * 1000)
check('without heartbeats it stops counting as live', (await store.liveSession('shp_s1', now)) === null && (await store.heartbeat('shp_s1', now)) === null)
const s2 = await store.startSession('shp_s1', 'live_2', 'booth-shp_s1-live_2', '', now)
{ const [old] = await su`select ended_at, last_seen_at from voxbazaar.live_sessions where id = 'live_1'`
  check('going live again ends the stale session at its last heartbeat and opens a new one', s2.id === 'live_2' && +old.ended_at === +old.last_seen_at, old) }
check('end closes the open session', (await store.endSession('shp_s1', now)) === true && (await store.liveSession('shp_s1', now)) === null && (await store.endSession('shp_s1', now)) === false)

// ---------- doorbell ----------
check('no ring yet', (await store.lastRing('usr_b1', 'shp_s1')) === null)
await store.ring('drb_1', 'shp_s1', 'usr_b1'); await store.ring('drb_2', 'shp_s1', 'usr_b2')
check('the last ring is read back', (await store.lastRing('usr_b1', 'shp_s1')) instanceof Date)
{ const r = await store.rings('shp_s1', 10)
  check('the seller sees first names only, newest first', r.map((x) => x.firstName).join() === 'Cy,Ana', r) }
check('vb_app cannot delete rings', (await sqlstate(() => app`delete from doorbell_rings`)) === '42501')
check('vb_app cannot backdate a ring', (await sqlstate(() => app`insert into doorbell_rings (id, shop_id, user_id, rung_at) values ('drb_x', 'shp_s1', 'usr_b1', now() - interval '1 day')`)) === '42501')

console.log(`\n${passed} passed, ${failed} failed`)
await app.close(); await su.close()
process.exit(failed ? 1 : 0)
