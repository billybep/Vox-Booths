// Live booths, doorbell and web push (migration 0021): routes/live.ts against an in-memory store, with fake LiveKit and
// VAPID settings and a fake push sender. The SQL itself is exercised by live.integration.ts on a disposable cluster.
import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { liveRoutes, type LiveDeps } from '../src/routes/live'
import { DOORBELL_WINDOW_MS, LIVE_GRACE_SECONDS, type LiveSessionRow, type LiveStore, type PushSubRow } from '../src/lib/live-store'
import { generateVapidKeys } from '../src/lib/web-push'
import { liveKitToken, readLiveKit } from '../src/lib/livekit'

const LK = { url: 'wss://vox.livekit.test', apiKey: 'APIkey123', apiSecret: 's'.repeat(40) }
const VAPID = { ...generateVapidKeys(), subject: 'mailto:support@voxbazaar.com' }
const USERS: Record<string, { id: string; fullName: string }> = { buyer: { id: 'usr_b', fullName: 'Ana Buyer' }, buyer2: { id: 'usr_c', fullName: 'Cy Lee' }, seller: { id: 'usr_s', fullName: 'Sam Maker' } }
const SHOPS = [{ id: 'shp_1', slug: 'clay', name: 'Clay & Co', owner_id: 'usr_s', status: 'approved' }, { id: 'shp_p', slug: 'pend', name: 'Pending Shop', owner_id: 'usr_p', status: 'pending' }]
const sub = (user: string, n: number): PushSubRow => ({ endpoint: `https://push.example.test/${user}/${n}`, user_id: user, p256dh: 'BP' + 'a'.repeat(85), auth: 'a'.repeat(22) })

function memoryStore(clock: { now: Date }) {
  const sessions: LiveSessionRow[] = [], subs: PushSubRow[] = [], rings: { id: string; shop_id: string; user_id: string; at: Date }[] = []
  const follows = new Set<string>()
  const live = (s: LiveSessionRow, now: Date) => !s.ended_at && now.getTime() - s.last_seen_at.getTime() < LIVE_GRACE_SECONDS * 1000
  const store: LiveStore = {
    async shop(slug) { const s = SHOPS.find((x) => x.slug === slug && x.status === 'approved'); return s ? { id: s.id, slug: s.slug, name: s.name, owner_id: s.owner_id } : null },
    async liveSession(shopId, now) { return sessions.find((s) => s.shop_id === shopId && live(s, now)) ?? null },
    async liveBooths(now) { return sessions.filter((s) => live(s, now)).map((s) => ({ shop: { slug: SHOPS.find((x) => x.id === s.shop_id)!.slug } as any, session: s })) },
    async startSession(shopId, id, room, title, now) {
      for (const s of sessions) if (s.shop_id === shopId && !s.ended_at && !live(s, now)) s.ended_at = s.last_seen_at
      const open = sessions.find((s) => s.shop_id === shopId && !s.ended_at)
      if (open) { open.last_seen_at = now; return open }
      const s = { id, shop_id: shopId, title, room, started_at: now, last_seen_at: now, ended_at: null, notified_at: null }
      sessions.push(s); return s
    },
    async heartbeat(shopId, now) { const s = sessions.find((x) => x.shop_id === shopId && live(x, now)); if (s) s.last_seen_at = now; return s ?? null },
    async endSession(shopId, now) { const s = sessions.find((x) => x.shop_id === shopId && !x.ended_at); if (s) s.ended_at = now; return !!s },
    async claimNotify(id, now) { const s = sessions.find((x) => x.id === id)!; if (s.notified_at) return false; s.notified_at = now; return true },
    async followerSubscriptions(shopId) { const owner = SHOPS.find((x) => x.id === shopId)!.owner_id; return subs.filter((s) => follows.has(`${s.user_id}:${shopId}`) && s.user_id !== owner) },
    async memberSubscriptions(userId) { return subs.filter((s) => s.user_id === userId) },
    async subscribe(userId, endpoint, p256dh, auth) { const i = subs.findIndex((s) => s.endpoint === endpoint); const row = { endpoint, user_id: userId, p256dh, auth }; if (i >= 0) subs[i] = row; else subs.push(row) },
    async unsubscribe(userId, endpoint) { const i = subs.findIndex((s) => s.endpoint === endpoint && s.user_id === userId); if (i >= 0) subs.splice(i, 1); return i >= 0 },
    async dropSubscription(endpoint) { const i = subs.findIndex((s) => s.endpoint === endpoint); if (i >= 0) subs.splice(i, 1) },
    async markUsed() {},
    async lastRing(userId, shopId) { const r = rings.filter((x) => x.user_id === userId && x.shop_id === shopId).at(-1); return r?.at ?? null },
    async ring(id, shopId, userId) { rings.push({ id, shop_id: shopId, user_id: userId, at: clock.now }) },
    async rings(shopId) { return rings.filter((r) => r.shop_id === shopId).reverse().map((r) => ({ at: r.at, firstName: USERS[Object.keys(USERS).find((k) => USERS[k]!.id === r.user_id)!]!.fullName.split(' ')[0]! })) },
  }
  return { store, sessions, subs, rings, follows }
}

function setup(opts: { livekit?: boolean; vapid?: boolean; missingTables?: boolean; gone?: string[] } = {}) {
  const clock = { now: new Date('2026-12-20T15:00:00Z') }
  const mem = memoryStore(clock)
  const pushed: { endpoint: string; message: any }[] = [], work: Promise<unknown>[] = []
  let seq = 0
  const missing = () => { throw Object.assign(new Error('relation does not exist'), { errno: '42P01' }) }
  const store: LiveStore = opts.missingTables ? new Proxy(mem.store, { get: (t, k) => (k === 'shop' ? (t as any)[k] : missing) }) : mem.store
  const who = (ctx: Ctx) => USERS[ctx.req.headers.get('x-test-user') || ''] ?? null
  const deps: LiveDeps = {
    store, currentUser: async (ctx) => who(ctx),
    requireUser: async (ctx) => { const u = who(ctx); if (!u) throw new ApiError(401, 'UNAUTHENTICATED', 'x'); return u },
    async requireSellerShop(ctx, access) {
      const u = who(ctx); if (!u) throw new ApiError(401, 'UNAUTHENTICATED', 'x')
      const shop = SHOPS.find((s) => s.owner_id === u.id); if (!shop) throw new ApiError(403, 'FORBIDDEN', 'x')
      if (access === 'live' && shop.status !== 'approved') throw new ApiError(403, 'SHOP_NOT_ACTIVE', 'x')
      return shop
    },
    livekit: opts.livekit === false ? null : LK, vapid: opts.vapid === false ? null : VAPID,
    async push(s, message) { pushed.push({ endpoint: s.endpoint, message }); return opts.gone?.includes(s.endpoint) ? 'gone' : 'sent' },
    background: (p) => { work.push(p) }, newId: (p) => `${p}_${++seq}`, now: () => clock.now,
  }
  const r = new Router(); liveRoutes(r, deps)
  async function call(method: string, path: string, u?: string, body: any = {}) {
    const url = new URL('http://api.test' + path)
    const m = r.match(method, url.pathname)
    if (!m || m === 'method') return { status: 404, body: null as any, headers: {} as any }
    const ctx = { req: new Request(url, { method, headers: u ? { 'x-test-user': u } : {} }), url, params: m.params, query: url.searchParams, body, ip: '127.0.0.1', cookies: {}, setCookie: [] } as Ctx
    try { return { status: 200, body: { data: await m.handler(ctx) as any }, headers: {} as any } }
    catch (e) { if (e instanceof ApiError) return { status: e.status, body: { error: { code: e.code, details: e.details } }, headers: e.headers ?? {} }; throw e }
  }
  return { ...mem, clock, pushed, work, call, settle: () => Promise.all(work) }
}
const validKeys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') }

describe('LiveKit tokens', () => {
  const decode = (t: string) => JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString())
  test('settings are read only when complete and safe', () => {
    expect(readLiveKit({ LIVEKIT_URL: 'wss://x.livekit.cloud', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32) })).not.toBeNull()
    expect(readLiveKit({ LIVEKIT_URL: 'https://x.livekit.cloud', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32) })).toBeNull()
    expect(readLiveKit({ LIVEKIT_URL: 'wss://x', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 'short' })).toBeNull()
    expect(readLiveKit({})).toBeNull()
  })
  test('HS256 signed with the API secret; publisher vs subscribe-only grants', () => {
    const t = liveKitToken(LK, { room: 'r1', identity: 'seller_1', name: 'Clay', publish: true }, 1_800_000_000)
    const [h, b, sig] = t.split('.')
    expect(createHmac('sha256', LK.apiSecret).update(`${h}.${b}`).digest('base64url')).toBe(sig!)
    const c = decode(t)
    expect(c).toMatchObject({ iss: 'APIkey123', sub: 'seller_1', name: 'Clay', exp: 1_800_000_000 + 4 * 3600, video: { room: 'r1', roomJoin: true, canPublish: true, canPublishSources: ['camera', 'microphone'] } })
    const v = decode(liveKitToken(LK, { room: 'r1', identity: 'viewer_1', publish: false }, 1_800_000_000)).video
    expect(v).toEqual({ room: 'r1', roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: false, hidden: true })
  })
})

describe('push subscriptions', () => {
  test('config tells the browser whether push is on', async () => {
    expect((await setup().call('GET', '/api/push/config')).body.data).toEqual({ enabled: true, publicKey: VAPID.publicKey })
    expect((await setup({ vapid: false }).call('GET', '/api/push/config')).body.data).toEqual({ enabled: false, publicKey: null })
  })
  test('subscribe needs a member, valid keys, and push switched on; same browser moves to the new member', async () => {
    const t = setup(), body = { endpoint: 'https://push.example.test/x', keys: validKeys }
    expect((await t.call('PUT', '/api/push/subscription', undefined, body)).status).toBe(401)
    expect((await t.call('PUT', '/api/push/subscription', 'buyer', { endpoint: 'http://x', keys: {} })).body.error.code).toBe('VALIDATION_ERROR')
    expect((await t.call('PUT', '/api/push/subscription', 'buyer', body)).body.data).toEqual({ subscribed: true })
    await t.call('PUT', '/api/push/subscription', 'buyer2', body)
    expect(t.subs.map((s) => s.user_id)).toEqual(['usr_c'])
    expect((await setup({ vapid: false }).call('PUT', '/api/push/subscription', 'buyer', body)).status).toBe(503)
  })
  test('unsubscribe removes only the member’s own row', async () => {
    const t = setup(); t.subs.push(sub('usr_b', 1))
    await t.call('DELETE', '/api/push/subscription', 'buyer2', { endpoint: sub('usr_b', 1).endpoint })
    expect(t.subs.length).toBe(1)
    await t.call('DELETE', '/api/push/subscription', 'buyer', { endpoint: sub('usr_b', 1).endpoint })
    expect(t.subs.length).toBe(0)
  })
  test('test notification goes to every device of the member', async () => {
    const t = setup(); t.subs.push(sub('usr_b', 1), sub('usr_b', 2), sub('usr_c', 1))
    expect((await t.call('POST', '/api/push/test', 'buyer')).body.data).toEqual({ devices: 2, sent: 2 })
    expect(t.pushed.map((p) => p.endpoint)).toEqual([sub('usr_b', 1).endpoint, sub('usr_b', 2).endpoint])
  })
})

describe('going live', () => {
  test('start: approved shops only, a publisher token, one open session per shop', async () => {
    const t = setup()
    const r = await t.call('POST', '/api/seller/live/start', 'seller', { title: 'Glazing mugs' })
    expect(r.body.data).toMatchObject({ url: LK.url, room: 'booth-shp_1-live_1', session: { id: 'live_1', title: 'Glazing mugs', startedAt: '2026-12-20T15:00:00.000Z' } })
    const again = await t.call('POST', '/api/seller/live/start', 'seller', {})
    expect(again.body.data.session.id).toBe('live_1')
    expect(t.sessions.length).toBe(1)
    expect((await t.call('POST', '/api/seller/live/start', 'seller', { title: 'x'.repeat(121) })).body.error.code).toBe('VALIDATION_ERROR')
    expect((await t.call('POST', '/api/seller/live/start', 'buyer')).status).toBe(403)
    expect((await setup({ livekit: false }).call('POST', '/api/seller/live/start', 'seller')).body.error.code).toBe('LIVE_UNAVAILABLE')
  })
  test('followers get "live now" once per session, never the owner; gone devices are dropped', async () => {
    const t = setup({ gone: [sub('usr_c', 1).endpoint] })
    t.follows.add('usr_b:shp_1'); t.follows.add('usr_c:shp_1'); t.follows.add('usr_s:shp_1')
    t.subs.push(sub('usr_b', 1), sub('usr_c', 1), sub('usr_s', 1), sub('usr_x', 1))
    await t.call('POST', '/api/seller/live/start', 'seller', { title: 'Glazing mugs' }); await t.settle()
    expect(t.pushed.map((p) => p.endpoint).sort()).toEqual([sub('usr_b', 1).endpoint, sub('usr_c', 1).endpoint])
    expect(t.pushed[0]!.message).toEqual({ title: 'Clay & Co is live now', body: 'Glazing mugs', url: '/shop/clay', tag: 'live-shp_1' })
    expect(t.subs.some((s) => s.user_id === 'usr_c')).toBe(false)
    await t.call('POST', '/api/seller/live/start', 'seller'); await t.settle()
    expect(t.pushed.length).toBe(2)
  })
  test('the booth is live while heartbeats arrive, then drops out without a scheduler', async () => {
    const t = setup()
    await t.call('POST', '/api/seller/live/start', 'seller')
    expect((await t.call('GET', '/api/shops/clay/live')).body.data).toEqual({ enabled: true, live: { id: 'live_1', title: '', startedAt: '2026-12-20T15:00:00.000Z' } })
    expect((await t.call('GET', '/api/live')).body.data.booths.length).toBe(1)
    t.clock.now = new Date(t.clock.now.getTime() + 60_000)
    expect((await t.call('POST', '/api/seller/live/heartbeat', 'seller')).status).toBe(200)
    t.clock.now = new Date(t.clock.now.getTime() + (LIVE_GRACE_SECONDS + 1) * 1000)
    expect((await t.call('GET', '/api/shops/clay/live')).body.data.live).toBeNull()
    expect((await t.call('POST', '/api/seller/live/heartbeat', 'seller')).body.error.code).toBe('NOT_LIVE')
    // Going live again ends the stale session and opens a new one.
    expect((await t.call('POST', '/api/seller/live/start', 'seller')).body.data.session.id).toBe('live_2')
    expect(t.sessions[0]!.ended_at).not.toBeNull()
  })
  test('end stops it at once', async () => {
    const t = setup()
    await t.call('POST', '/api/seller/live/start', 'seller')
    expect((await t.call('POST', '/api/seller/live/end', 'seller')).body.data).toEqual({ ended: true })
    expect((await t.call('GET', '/api/shops/clay/live')).body.data.live).toBeNull()
  })
  test('viewers get a subscribe-only token while live; 409 otherwise', async () => {
    const t = setup()
    expect((await t.call('POST', '/api/shops/clay/live/viewer')).body.error.code).toBe('NOT_LIVE')
    await t.call('POST', '/api/seller/live/start', 'seller')
    const v = (await t.call('POST', '/api/shops/clay/live/viewer')).body.data
    expect(v.room).toBe('booth-shp_1-live_1')
    expect(JSON.parse(Buffer.from(v.token.split('.')[1], 'base64url').toString()).video.canPublish).toBe(false)
    expect((await t.call('POST', '/api/shops/pend/live/viewer')).status).toBe(404)
  })
  test('without LiveKit nothing is live and the seller page says so', async () => {
    const t = setup({ livekit: false })
    expect((await t.call('GET', '/api/live')).body.data).toEqual({ enabled: false, booths: [] })
    expect((await t.call('GET', '/api/shops/clay/live')).body.data).toEqual({ enabled: false, live: null })
    expect((await t.call('GET', '/api/seller/live', 'seller')).body.data).toMatchObject({ enabled: false, canGoLive: true, session: null })
  })
})

describe('doorbell', () => {
  test('a member rings; the owner’s devices get the alert; once per 10 minutes per shop', async () => {
    const t = setup(); t.subs.push(sub('usr_s', 1), sub('usr_b', 1))
    expect((await t.call('POST', '/api/shops/clay/doorbell')).status).toBe(401)
    expect((await t.call('POST', '/api/shops/clay/doorbell', 'buyer')).body.data).toEqual({ rung: true, notified: true })
    expect(t.pushed).toEqual([{ endpoint: sub('usr_s', 1).endpoint, message: { title: 'Someone is at your booth', body: 'Ana rang the doorbell at Clay & Co. Go live to say hi.', url: '/studio/live', tag: 'doorbell-shp_1' } }])
    const again = await t.call('POST', '/api/shops/clay/doorbell', 'buyer')
    expect([again.status, again.body.error.code, again.headers['Retry-After']]).toEqual([429, 'RATE_LIMITED', '600'])
    expect((await t.call('POST', '/api/shops/clay/doorbell', 'buyer2')).status).toBe(200)
    t.clock.now = new Date(t.clock.now.getTime() + DOORBELL_WINDOW_MS)
    expect((await t.call('POST', '/api/shops/clay/doorbell', 'buyer')).status).toBe(200)
    expect((await t.call('POST', '/api/shops/clay/doorbell', 'seller')).body.error.code).toBe('OWN_SHOP')
    expect((await t.call('GET', '/api/seller/live', 'seller')).body.data.rings.map((r: any) => r.firstName)).toEqual(['Ana', 'Cy', 'Ana'])
  })
  test('the ring is recorded even when the maker has no device; notified is false', async () => {
    const t = setup({ vapid: false })
    expect((await t.call('POST', '/api/shops/clay/doorbell', 'buyer')).body.data).toEqual({ rung: true, notified: false })
    expect(t.rings.length).toBe(1)
  })
})

describe('before migration 0021', () => {
  test('reads answer as if nothing is live; writes answer 503', async () => {
    const t = setup({ missingTables: true })
    expect((await t.call('GET', '/api/live')).body.data).toEqual({ enabled: true, booths: [] })
    expect((await t.call('GET', '/api/shops/clay/live')).body.data.live).toBeNull()
    expect((await t.call('POST', '/api/seller/live/start', 'seller')).body.error.code).toBe('FEATURE_UNAVAILABLE')
    expect((await t.call('POST', '/api/shops/clay/doorbell', 'buyer')).body.error.code).toBe('FEATURE_UNAVAILABLE')
    expect((await t.call('PUT', '/api/push/subscription', 'buyer', { endpoint: 'https://push.example.test/x', keys: validKeys })).body.error.code).toBe('FEATURE_UNAVAILABLE')
  })
})
