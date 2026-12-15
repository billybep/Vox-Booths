// Live booths, the doorbell and web push (migration 0021; contract: docs/API_CONTRACT.md "Live booths, doorbell and
// push"). Video runs on LiveKit (lib/livekit.ts) and push on VAPID (lib/web-push.ts); both are optional services: without
// their settings the routes answer `enabled: false` (reads) or 503 (writes), and nothing else changes.
//
// Members and sellers are always the signed-in user from the session; no route takes a user or shop id from the body.
// Until 0021 is applied the tables do not exist: reads answer as if nothing is live, writes answer 503.
import { Router, fail, notFound, ApiError, type Ctx } from '../lib/http'
import type { LiveStore, LiveSessionRow, PushSubRow } from '../lib/live-store'
import { DOORBELL_WINDOW_MS } from '../lib/live-store'
import { liveKitToken, readLiveKit, type LiveKitConfig } from '../lib/livekit'
import { readVapid, sendPush, subscriptionErrors, type PushOutcome, type VapidKeys } from '../lib/web-push'

export interface LiveDeps {
  store: LiveStore
  currentUser(ctx: Ctx): Promise<{ id: string; fullName: string } | null>
  requireUser(ctx: Ctx): Promise<{ id: string; fullName: string }>
  /** The signed-in seller's shop, checked for `access` (lib/shop-policy.ts). */
  requireSellerShop(ctx: Ctx, access: 'read' | 'live'): Promise<{ id: string; slug: string; name: string; status: string }>
  livekit: LiveKitConfig | null
  vapid: VapidKeys | null
  push(sub: PushSubRow, message: Record<string, unknown>, vapid: VapidKeys): Promise<PushOutcome>
  /** Runs work after the response (follower alerts); tests await it. */
  background(work: Promise<unknown>): void
  newId(prefix: string): string
  now(): Date
}

let cached: Promise<LiveDeps> | null = null
const realDeps = (): Promise<LiveDeps> => (cached ??= (async () => {
  const [{ sql, uid }, auth, { createLiveStore }] = await Promise.all([import('../lib/db'), import('../lib/auth'), import('../lib/live-store')])
  return {
    store: createLiveStore(sql as any), currentUser: auth.currentUser as any, requireUser: auth.requireUser as any,
    async requireSellerShop(ctx, access) { const { shop } = await auth.requireSeller(ctx, access as any); return shop },
    livekit: readLiveKit(), vapid: readVapid(),
    push: (sub, message, vapid) => sendPush(sub, message, vapid),
    background: (work) => { work.catch((e) => console.error(JSON.stringify({ event: 'live_background_failed', error: String(e?.message || e).slice(0, 200) }))) },
    newId: uid, now: () => new Date(),
  }
})())

/** SQLSTATE 42P01 (undefined_table): migration 0021 is not applied yet. */
const missingTable = (e: unknown) => !!e && typeof e === 'object' && ['errno', 'code'].some((k) => (e as any)[k] === '42P01')
async function read<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try { return await fn() } catch (e) { if (missingTable(e)) return fallback; throw e }
}
async function write<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch (e) {
    if (missingTable(e)) fail(503, 'FEATURE_UNAVAILABLE', 'Live booths and notifications are not available yet. Please try again later.')
    throw e
  }
}

const sessionDto = (s: LiveSessionRow) => ({ id: s.id, title: s.title, startedAt: new Date(s.started_at).toISOString() })
const TITLE_MAX = 120

/** Sends one message to many subscriptions; deletes the ones the push service reports gone. */
async function fanOut(d: LiveDeps, subs: PushSubRow[], message: Record<string, unknown>) {
  if (!d.vapid || !subs.length) return { sent: 0, gone: 0, failed: 0 }
  const out = { sent: 0, gone: 0, failed: 0 }, used: string[] = []
  for (let i = 0; i < subs.length; i += 20) {
    const batch = subs.slice(i, i + 20)
    const results = await Promise.all(batch.map((s) => d.push(s, message, d.vapid!)))
    for (const [j, r] of results.entries()) {
      out[r]++
      if (r === 'gone') await d.store.dropSubscription(batch[j]!.endpoint)
      if (r === 'sent') used.push(batch[j]!.endpoint)
    }
  }
  await d.store.markUsed(used, d.now())
  return out
}

export function liveRoutes(r: Router, injected?: LiveDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())

  // ---------------- Push subscriptions (any signed-in member) ----------------

  r.get('/api/push/config', async () => {
    const { vapid } = await deps()
    return { enabled: !!vapid, publicKey: vapid?.publicKey ?? null }
  })
  r.put('/api/push/subscription', async (ctx) => {
    const d = await deps(), user = await d.requireUser(ctx)
    if (!d.vapid) fail(503, 'PUSH_UNAVAILABLE', 'Notifications are not available yet.')
    const details = subscriptionErrors(ctx.body)
    if (details.length) throw new ApiError(422, 'VALIDATION_ERROR', 'This browser’s notification details were not accepted.', details)
    const b = ctx.body
    await write(() => d.store.subscribe(user.id, b.endpoint, b.keys.p256dh, b.keys.auth))
    return { subscribed: true }
  })
  r.delete('/api/push/subscription', async (ctx) => {
    const d = await deps(), user = await d.requireUser(ctx)
    const endpoint = String(ctx.body?.endpoint ?? '')
    if (!endpoint) throw new ApiError(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'endpoint', message: 'Missing push endpoint' }])
    await write(() => d.store.unsubscribe(user.id, endpoint))
    return { subscribed: false }
  })
  // A test notification to every device of the signed-in member.
  r.post('/api/push/test', async (ctx) => {
    const d = await deps(), user = await d.requireUser(ctx)
    if (!d.vapid) fail(503, 'PUSH_UNAVAILABLE', 'Notifications are not available yet.')
    const subs = await read(() => d.store.memberSubscriptions(user.id), [] as PushSubRow[])
    const res = await fanOut(d, subs, { title: 'Notifications are on', body: 'This is how VoxBooths alerts will look.', url: '/account', tag: 'vb-test' })
    return { devices: subs.length, sent: res.sent }
  })

  // ---------------- Public: who is live ----------------

  r.get('/api/live', async (ctx) => {
    ctx.cacheControl = 'no-cache'
    const d = await deps()
    if (!d.livekit) return { enabled: false, booths: [] }
    const rows = await read(() => d.store.liveBooths(d.now(), 24), [])
    return { enabled: true, booths: rows.map((x) => ({ shop: x.shop, session: sessionDto(x.session) })) }
  })
  r.get('/api/shops/:slug/live', async (ctx) => {
    ctx.cacheControl = 'no-cache'
    const d = await deps()
    const shop = await d.store.shop(ctx.params.slug!)
    if (!shop) notFound('Shop')
    if (!d.livekit) return { enabled: false, live: null }
    const s = await read(() => d.store.liveSession(shop!.id, d.now()), null)
    return { enabled: true, live: s ? sessionDto(s) : null }
  })
  // A subscribe-only LiveKit token for watching a live booth. Signed-out visitors may watch.
  r.post('/api/shops/:slug/live/viewer', async (ctx) => {
    const d = await deps()
    const shop = await d.store.shop(ctx.params.slug!)
    if (!shop) notFound('Shop')
    if (!d.livekit) fail(503, 'LIVE_UNAVAILABLE', 'Live booths are not available yet.')
    const s = await read(() => d.store.liveSession(shop!.id, d.now()), null)
    if (!s) fail(409, 'NOT_LIVE', 'This booth is not live right now.')
    const user = await d.currentUser(ctx)
    const identity = `viewer_${d.newId('v').slice(2)}`
    const token = liveKitToken(d.livekit!, { room: s!.room, identity, name: user ? firstName(user.fullName) : 'Guest', publish: false })
    return { url: d.livekit!.url, token, room: s!.room, session: sessionDto(s!) }
  })

  // ---------------- Doorbell (signed-in member → the shop owner) ----------------

  r.post('/api/shops/:slug/doorbell', async (ctx) => {
    const d = await deps(), user = await d.requireUser(ctx)
    const shop = await d.store.shop(ctx.params.slug!)
    if (!shop) notFound('Shop')
    if (shop!.owner_id === user.id) fail(409, 'OWN_SHOP', 'This is your own booth.')
    const now = d.now()
    const last = await write(() => d.store.lastRing(user.id, shop!.id))
    if (last && now.getTime() - new Date(last).getTime() < DOORBELL_WINDOW_MS) {
      const retry = Math.ceil((DOORBELL_WINDOW_MS - (now.getTime() - new Date(last).getTime())) / 1000)
      throw new ApiError(429, 'RATE_LIMITED', 'You rang this doorbell a moment ago. The maker has been told.', undefined, { 'Retry-After': String(Math.max(retry, 1)) })
    }
    await write(() => d.store.ring(d.newId('drb'), shop!.id, user.id))
    const subs = await read(() => d.store.memberSubscriptions(shop!.owner_id), [] as PushSubRow[])
    const res = await fanOut(d, subs, { title: 'Someone is at your booth', body: `${firstName(user.fullName)} rang the doorbell at ${shop!.name}. Go live to say hi.`,
      url: '/studio/live', tag: `doorbell-${shop!.id}` })
    // `notified` tells the member whether the maker has a device with notifications on; it never says which.
    return { rung: true, notified: res.sent > 0 }
  })

  // ---------------- Seller: go live ----------------

  r.get('/api/seller/live', async (ctx) => {
    const d = await deps(), shop = await d.requireSellerShop(ctx, 'read'), user = await d.requireUser(ctx)
    const now = d.now()
    const [s, rings, subs] = await Promise.all([
      d.livekit ? read(() => d.store.liveSession(shop.id, now), null) : Promise.resolve(null),
      read(() => d.store.rings(shop.id, 20), []),
      read(() => d.store.memberSubscriptions(user.id), [] as PushSubRow[]),
    ])
    return { enabled: !!d.livekit, canGoLive: shop.status === 'approved', pushEnabled: !!d.vapid, devices: subs.length,
      session: s ? sessionDto(s) : null, rings: rings.map((x) => ({ at: new Date(x.at).toISOString(), firstName: x.firstName })) }
  })
  r.post('/api/seller/live/start', async (ctx) => {
    const d = await deps(), shop = await d.requireSellerShop(ctx, 'live')
    if (!d.livekit) fail(503, 'LIVE_UNAVAILABLE', 'Live booths are not available yet.')
    const title = typeof ctx.body?.title === 'string' ? ctx.body.title.trim() : ''
    if (ctx.body?.title != null && typeof ctx.body.title !== 'string') throw new ApiError(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'title', message: 'Enter a title' }])
    if (title.length > TITLE_MAX) throw new ApiError(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'title', message: `Keep the title to ${TITLE_MAX} characters` }])
    const now = d.now(), id = d.newId('live')
    const s = await write(() => d.store.startSession(shop.id, id, `booth-${shop.id}-${id}`, title, now))
    const token = liveKitToken(d.livekit!, { room: s.room, identity: `seller_${shop.id}`, name: shop.name, publish: true })
    // "Live now" goes to followers once per session, after the response.
    if (!s.notified_at && d.vapid) d.background((async () => {
      if (!(await d.store.claimNotify(s.id, d.now()))) return
      const subs = await d.store.followerSubscriptions(shop.id)
      await fanOut(d, subs, { title: `${shop.name} is live now`, body: s.title || 'Drop by their booth and say hi.', url: `/shop/${shop.slug}`, tag: `live-${shop.id}` })
    })())
    return { session: sessionDto(s), url: d.livekit!.url, token, room: s.room }
  })
  r.post('/api/seller/live/heartbeat', async (ctx) => {
    const d = await deps(), shop = await d.requireSellerShop(ctx, 'live')
    const s = await write(() => d.store.heartbeat(shop.id, d.now()))
    if (!s) fail(409, 'NOT_LIVE', 'Your booth is not live. Go live again to keep streaming.')
    return { session: sessionDto(s!) }
  })
  r.post('/api/seller/live/end', async (ctx) => {
    const d = await deps(), shop = await d.requireSellerShop(ctx, 'read')
    const ended = await write(() => d.store.endSession(shop.id, d.now()))
    return { ended }
  })
}

const firstName = (full: string) => String(full || '').trim().split(/\s+/)[0] || 'Someone'
