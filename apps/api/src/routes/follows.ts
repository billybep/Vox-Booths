// Follow a maker and Bazaar Day reminders (migration 0018; contract: docs/API_CONTRACT.md "Follows and reminders").
//
// Public: a shop's follower count, and a Bazaar Day as a calendar file. Signed-in members (any role): follow and unfollow
// an approved shop, ask for or cancel a reminder about a published Bazaar Day, and list both. The member is always the
// signed-in user from the session; no route takes a user id from the request.
//
// Until 0018 is applied the tables do not exist: reads answer as if nothing is followed, writes answer 503.
import { Router, corsHeaders, fail, notFound, ok, type Ctx } from '../lib/http'
import type { FollowStore } from '../lib/follow-store'
import { bazaarDayIcs } from '../lib/follows'
import { phaseOf } from '../lib/bazaar-days'
import { readStoreHours, storeHoursStatus } from '../lib/store-hours'

export interface FollowDeps {
  store: FollowStore
  currentUser(ctx: Ctx): Promise<{ id: string } | null>
  requireUser(ctx: Ctx): Promise<{ id: string }>
  now(): Date
  webUrl: string
}

let cached: Promise<FollowDeps> | null = null
const realDeps = (): Promise<FollowDeps> => (cached ??= (async () => {
  const [{ sql }, { currentUser, requireUser }, { createFollowStore }, { env }] =
    await Promise.all([import('../lib/db'), import('../lib/auth'), import('../lib/follow-store'), import('../lib/env')])
  return { store: createFollowStore(sql as any), currentUser, requireUser, now: () => new Date(), webUrl: env.webUrl }
})())

/** SQLSTATE 42P01 (undefined_table): migration 0018 is not applied yet. */
const missingTable = (e: unknown) => !!e && typeof e === 'object' && ['errno', 'code'].some((k) => (e as any)[k] === '42P01')
async function read<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try { return await fn() } catch (e) { if (missingTable(e)) return fallback; throw e }
}
async function write<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch (e) {
    if (missingTable(e)) fail(503, 'FEATURE_UNAVAILABLE', 'Following and reminders are not available yet. Please try again later.')
    throw e
  }
}

export function followRoutes(r: Router, injected?: FollowDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())

  // ---------------- Follow a maker ----------------

  async function shopFor(store: FollowStore, slug: string) {
    const shop = await store.shop(slug)
    if (!shop) notFound('Shop')
    return shop!
  }
  // Anyone may read the count; `following` is true only for the signed-in member who follows the shop.
  r.get('/api/shops/:slug/follow', async (ctx) => {
    const { store, currentUser } = await deps()
    const [shop, user] = await Promise.all([shopFor(store, ctx.params.slug!), currentUser(ctx)])
    return read(() => store.followState(user?.id ?? null, shop.id), { following: false, followers: 0 })
  })
  r.put('/api/shops/:slug/follow', async (ctx) => {
    const { store, requireUser } = await deps()
    const user = await requireUser(ctx)
    const shop = await shopFor(store, ctx.params.slug!)
    return write(async () => { await store.follow(user.id, shop.id); return store.followState(user.id, shop.id) })
  })
  r.delete('/api/shops/:slug/follow', async (ctx) => {
    const { store, requireUser } = await deps()
    const user = await requireUser(ctx)
    const shop = await shopFor(store, ctx.params.slug!)
    return write(async () => { await store.unfollow(user.id, shop.id); return store.followState(user.id, shop.id) })
  })
  r.get('/api/me/following', async (ctx) => {
    const { store, requireUser, now } = await deps()
    const user = await requireUser(ctx), t = now()
    const rows = await read(() => store.following(user.id, t), [])
    return ok(rows.map((row) => ({
      shop: row.shop,
      followedAt: new Date(row.followed_at).toISOString(),
      ...storeHoursStatus(readStoreHours(row.store_hours), t),
      nextBazaarDay: row.next_day ? { slug: row.next_day.slug, name: row.next_day.name, startsAt: row.next_day.starts_at.toISOString() } : null,
    })), { total: rows.length })
  })

  // ---------------- Bazaar Day reminders ----------------

  async function dayFor(store: FollowStore, idOrSlug: string) {
    const day = await store.day(idOrSlug)
    if (!day) notFound('Bazaar Day')
    return day!
  }
  r.get('/api/bazaar-days/:idOrSlug/reminder', async (ctx) => {
    const { store, requireUser } = await deps()
    const user = await requireUser(ctx)
    const day = await dayFor(store, ctx.params.idOrSlug!)
    return { reminded: await read(() => store.reminded(user.id, day.id), false) }
  })
  // Only a published Bazaar Day that has not started can get a new reminder (409 otherwise). Cancelling always works.
  r.put('/api/bazaar-days/:idOrSlug/reminder', async (ctx) => {
    const { store, requireUser, now } = await deps()
    const user = await requireUser(ctx)
    const day = await dayFor(store, ctx.params.idOrSlug!)
    if (day.status !== 'published') fail(409, 'BAZAAR_DAY_CANCELLED', 'This Bazaar Day was cancelled.')
    if (new Date(day.starts_at).getTime() <= now().getTime()) fail(409, 'BAZAAR_DAY_STARTED', 'This Bazaar Day has already started.')
    return write(async () => { await store.remind(user.id, day.id); return { reminded: true } })
  })
  r.delete('/api/bazaar-days/:idOrSlug/reminder', async (ctx) => {
    const { store, requireUser } = await deps()
    const user = await requireUser(ctx)
    const day = await dayFor(store, ctx.params.idOrSlug!)
    return write(async () => { await store.unremind(user.id, day.id); return { reminded: false } })
  })
  r.get('/api/me/reminders', async (ctx) => {
    const { store, requireUser, now } = await deps()
    const user = await requireUser(ctx), t = now()
    const rows = await read(() => store.reminders(user.id, t), [])
    return ok(rows.map((d) => ({
      id: d.id, slug: d.slug, name: d.name, theme: d.theme || null, startsAt: new Date(d.starts_at).toISOString(),
      endsAt: new Date(d.ends_at).toISOString(), timeZone: d.time_zone, status: d.status, phase: phaseOf(d, t),
    })), { total: rows.length })
  })

  // ---------------- Add to calendar ----------------

  // A standard .ics file any calendar app opens. Public: it holds only what the public Bazaar Day page shows.
  r.get('/api/bazaar-days/:idOrSlug/calendar.ics', async (ctx) => {
    const { store, webUrl, now } = await deps()
    const day = await dayFor(store, ctx.params.idOrSlug!)
    const body = bazaarDayIcs({ id: day.id, slug: day.slug, name: day.name, theme: day.theme || null,
      startsAt: new Date(day.starts_at), endsAt: new Date(day.ends_at), status: day.status }, webUrl, now())
    return new Response(body, { headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${day.slug}.ics"`,
      'Cache-Control': 'public, max-age=300',
      ...corsHeaders(ctx.req.headers.get('origin')),
    } })
  })
}
