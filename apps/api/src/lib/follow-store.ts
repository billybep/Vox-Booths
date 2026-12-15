// Data access for follows and Bazaar Day reminders (migration 0018). Every member-scoped query takes the member id the
// route read from the session; nothing here takes it from request input. Reads of bazaar_events run without a vbx
// actor, so row level security (0015) shows published and cancelled days only, never drafts.
import type { SQL } from 'bun'
import { SHOP_COLUMNS, shopSummary } from './catalog'

export interface DayRow { id: string; slug: string; name: string; theme: string; starts_at: Date; ends_at: Date; time_zone: string; status: string }
/** `shop` is already the public shop summary (catalog.shopSummary); `store_hours` is the raw 0017 column. */
export interface FollowedShopRow { shop: ReturnType<typeof shopSummary>; store_hours: unknown; followed_at: Date; next_day: { slug: string; name: string; starts_at: Date } | null }

export interface FollowStore {
  /** An approved shop by slug, or null. */
  shop(slug: string): Promise<{ id: string; slug: string; name: string } | null>
  followState(userId: string | null, shopId: string): Promise<{ following: boolean; followers: number }>
  follow(userId: string, shopId: string): Promise<void>
  unfollow(userId: string, shopId: string): Promise<void>
  /** The member's followed shops that are still approved, newest follow first, with each shop's next Bazaar Day booth. */
  following(userId: string, now: Date): Promise<FollowedShopRow[]>
  /** A published or cancelled Bazaar Day by id or slug (drafts are hidden by RLS). */
  day(idOrSlug: string): Promise<DayRow | null>
  reminded(userId: string, eventId: string): Promise<boolean>
  remind(userId: string, eventId: string): Promise<void>
  unremind(userId: string, eventId: string): Promise<void>
  /** Bazaar Days the member asked to be reminded about that have not ended, soonest first. */
  reminders(userId: string, now: Date): Promise<DayRow[]>
}

const DAY = (tx: any) => tx`e.id, e.slug, e.name, e.theme, e.starts_at, e.ends_at, e.time_zone, e.status`

export function createFollowStore(sql: SQL): FollowStore {
  const q = sql as any
  return {
    async shop(slug) {
      const [s] = await q`select id, slug, name from shops where slug = ${slug} and status = 'approved'`
      return s ?? null
    },
    async followState(userId, shopId) {
      const [r] = await q`select (select count(*)::int from shop_follows f join users u on u.id = f.user_id
          where f.shop_id = ${shopId} and u.status = 'active') as followers,
        ${userId ? q`exists(select 1 from shop_follows where user_id = ${userId} and shop_id = ${shopId})` : q`false`} as following`
      return { following: r.following === true, followers: Number(r.followers) }
    },
    async follow(userId, shopId) { await q`insert into shop_follows (user_id, shop_id) values (${userId}, ${shopId}) on conflict do nothing` },
    async unfollow(userId, shopId) { await q`delete from shop_follows where user_id = ${userId} and shop_id = ${shopId}` },
    async following(userId, now) {
      const rows = await q`select ${SHOP_COLUMNS(q)}, f.created_at as followed_at,
          (select json_build_object('slug', e.slug, 'name', e.name, 'starts_at', e.starts_at)
            from event_booths b join bazaar_events e on e.id = b.event_id
            where b.shop_id = s.id and b.status = 'claimed' and e.status = 'published' and e.ends_at > ${now}
            order by e.starts_at limit 1) as next_day
        from shop_follows f join shops s on s.id = f.shop_id left join verifications v on v.shop_id = s.id
        where f.user_id = ${userId} and s.status = 'approved'
        order by f.created_at desc, s.name limit 200`
      return [...rows].map((r: any) => ({ shop: shopSummary(r), store_hours: r.store_hours, followed_at: r.followed_at, next_day: r.next_day ? { ...r.next_day, starts_at: new Date(r.next_day.starts_at) } : null }))
    },
    async day(idOrSlug) {
      const [d] = await q`select ${DAY(q)} from bazaar_events e where e.id = ${idOrSlug} or e.slug = ${idOrSlug}`
      return d ?? null
    },
    async reminded(userId, eventId) {
      const [r] = await q`select 1 from bazaar_reminders where user_id = ${userId} and event_id = ${eventId}`
      return !!r
    },
    async remind(userId, eventId) { await q`insert into bazaar_reminders (user_id, event_id) values (${userId}, ${eventId}) on conflict do nothing` },
    async unremind(userId, eventId) { await q`delete from bazaar_reminders where user_id = ${userId} and event_id = ${eventId}` },
    async reminders(userId, now) {
      return [...await q`select ${DAY(q)} from bazaar_reminders r join bazaar_events e on e.id = r.event_id
        where r.user_id = ${userId} and e.ends_at > ${now} order by e.starts_at, e.id limit 50`]
    },
  }
}
