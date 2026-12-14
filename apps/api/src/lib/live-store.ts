// Data access for live booths, the doorbell and web push subscriptions (migration 0021). Member queries take the
// member id the route read from the session; seller queries take the seller's own shop id. Nothing here takes an id
// for another member or shop from request input.
import type { SQL } from 'bun'
import { SHOP_COLUMNS, shopSummary } from './catalog'

/** A session counts as live while open and its seller page sent a heartbeat within this window. */
export const LIVE_GRACE_SECONDS = 90
/** A member may ring one shop's doorbell once per this window. */
export const DOORBELL_WINDOW_MS = 10 * 60_000

export interface LiveSessionRow { id: string; shop_id: string; title: string; room: string; started_at: Date; last_seen_at: Date; ended_at: Date | null; notified_at: Date | null }
export interface PushSubRow { endpoint: string; user_id: string; p256dh: string; auth: string }
export interface ShopRef { id: string; slug: string; name: string; owner_id: string }

export interface LiveStore {
  /** An approved shop by slug, or null. */
  shop(slug: string): Promise<ShopRef | null>
  /** The shop's live session (open, heartbeat within the grace window), or null. */
  liveSession(shopId: string, now: Date): Promise<LiveSessionRow | null>
  /** Approved shops that are live now, newest session first, with their public summary. */
  liveBooths(now: Date, limit: number): Promise<{ shop: ReturnType<typeof shopSummary>; session: LiveSessionRow }[]>
  /** Ends a stale open session (no heartbeat within the grace window) and opens a new one; returns the open session. */
  startSession(shopId: string, id: string, room: string, title: string, now: Date): Promise<LiveSessionRow>
  heartbeat(shopId: string, now: Date): Promise<LiveSessionRow | null>
  endSession(shopId: string, now: Date): Promise<boolean>
  /** Marks the "live now" push as sent; true only for the one caller that set it. */
  claimNotify(sessionId: string, now: Date): Promise<boolean>
  /** Push subscriptions of active members who follow the shop (never the owner). */
  followerSubscriptions(shopId: string): Promise<PushSubRow[]>
  /** Push subscriptions of one member. */
  memberSubscriptions(userId: string): Promise<PushSubRow[]>
  subscribe(userId: string, endpoint: string, p256dh: string, auth: string): Promise<void>
  unsubscribe(userId: string, endpoint: string): Promise<boolean>
  /** Deletes a subscription the push service reported gone (404/410), whoever owns it. */
  dropSubscription(endpoint: string): Promise<void>
  markUsed(endpoints: string[], now: Date): Promise<void>
  lastRing(userId: string, shopId: string): Promise<Date | null>
  ring(id: string, shopId: string, userId: string): Promise<void>
  /** The shop's latest rings with the member's first name only. */
  rings(shopId: string, limit: number): Promise<{ at: Date; firstName: string }[]>
}

export function createLiveStore(sql: SQL): LiveStore {
  const q = sql as any
  const grace = `${LIVE_GRACE_SECONDS} seconds`
  return {
    async shop(slug) {
      const [s] = await q`select id, slug, name, owner_id from shops where slug = ${slug} and status = 'approved'`
      return s ?? null
    },
    async liveSession(shopId, now) {
      const [r] = await q`select * from live_sessions where shop_id = ${shopId} and ended_at is null and last_seen_at > ${now}::timestamptz - ${grace}::interval`
      return r ?? null
    },
    async liveBooths(now, limit) {
      const rows = await q`select ls.id as ls_id, ls.title as ls_title, ls.room as ls_room, ls.started_at as ls_started_at, ls.last_seen_at as ls_last_seen_at,
          ls.notified_at as ls_notified_at, ${SHOP_COLUMNS()}
        from live_sessions ls join shops s on s.id = ls.shop_id left join verifications v on v.shop_id = s.id
        where ls.ended_at is null and ls.last_seen_at > ${now}::timestamptz - ${grace}::interval and s.status = 'approved'
        order by ls.started_at desc limit ${limit}`
      return rows.map((r: any) => ({ shop: shopSummary(r), session: { id: r.ls_id, shop_id: r.id, title: r.ls_title, room: r.ls_room, started_at: r.ls_started_at, last_seen_at: r.ls_last_seen_at, ended_at: null, notified_at: r.ls_notified_at } }))
    },
    async startSession(shopId, id, room, title, now) {
      return q.begin(async (tx: any) => {
        // A stale open session (page closed without "End") is ended at its last heartbeat.
        await tx`update live_sessions set ended_at = last_seen_at where shop_id = ${shopId} and ended_at is null and last_seen_at <= ${now}::timestamptz - ${grace}::interval`
        const [open] = await tx`select * from live_sessions where shop_id = ${shopId} and ended_at is null for update`
        if (open) { const [r] = await tx`update live_sessions set last_seen_at = ${now} where id = ${open.id} returning *`; return r }
        const [r] = await tx`insert into live_sessions (id, shop_id, title, room) values (${id}, ${shopId}, ${title}, ${room}) returning *`
        return r
      })
    },
    async heartbeat(shopId, now) {
      const [r] = await q`update live_sessions set last_seen_at = ${now} where shop_id = ${shopId} and ended_at is null
        and last_seen_at > ${now}::timestamptz - ${grace}::interval returning *`
      return r ?? null
    },
    async endSession(shopId, now) {
      const r = await q`update live_sessions set ended_at = greatest(${now}::timestamptz, started_at) where shop_id = ${shopId} and ended_at is null returning id`
      return r.length > 0
    },
    async claimNotify(sessionId, now) {
      const r = await q`update live_sessions set notified_at = ${now} where id = ${sessionId} and notified_at is null returning id`
      return r.length > 0
    },
    async followerSubscriptions(shopId) {
      return q`select p.endpoint, p.user_id, p.p256dh, p.auth from push_subscriptions p
        join shop_follows f on f.user_id = p.user_id and f.shop_id = ${shopId}
        join users u on u.id = p.user_id and u.status = 'active'
        join shops s on s.id = ${shopId} and s.owner_id <> p.user_id`
    },
    async memberSubscriptions(userId) {
      return q`select p.endpoint, p.user_id, p.p256dh, p.auth from push_subscriptions p join users u on u.id = p.user_id and u.status = 'active' where p.user_id = ${userId}`
    },
    async subscribe(userId, endpoint, p256dh, auth) {
      await q`insert into push_subscriptions (endpoint, user_id, p256dh, auth) values (${endpoint}, ${userId}, ${p256dh}, ${auth})
        on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`
    },
    async unsubscribe(userId, endpoint) {
      const r = await q`delete from push_subscriptions where endpoint = ${endpoint} and user_id = ${userId} returning endpoint`
      return r.length > 0
    },
    async dropSubscription(endpoint) { await q`delete from push_subscriptions where endpoint = ${endpoint}` },
    async markUsed(endpoints, now) { if (endpoints.length) await q`update push_subscriptions set last_used_at = ${now} where endpoint in ${q(endpoints)}` },
    async lastRing(userId, shopId) {
      const [r] = await q`select max(rung_at) as at from doorbell_rings where user_id = ${userId} and shop_id = ${shopId}`
      return r?.at ?? null
    },
    async ring(id, shopId, userId) { await q`insert into doorbell_rings (id, shop_id, user_id) values (${id}, ${shopId}, ${userId})` },
    async rings(shopId, limit) {
      const rows = await q`select d.rung_at, u.full_name from doorbell_rings d join users u on u.id = d.user_id where d.shop_id = ${shopId} order by d.rung_at desc limit ${limit}`
      return rows.map((r: any) => ({ at: r.rung_at, firstName: String(r.full_name || '').trim().split(/\s+/)[0] || 'Someone' }))
    },
  }
}
