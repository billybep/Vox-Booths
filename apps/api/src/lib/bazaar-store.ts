// Bazaar Day data access (migrations 0015-0016, 0020).
//
// Every query runs inside `transaction(actor, fn)`. The actor comes from the authenticated session (never from request
// input) and is written to vbx.actor / vbx.actor_type with set_config(..., true), so it is transaction-local and cannot
// leak into another request. Reads go through it too: row level security shows drafts and booth history only to a
// staff actor, and a seller's own withdrawn booths only to that seller. Public reads use the 'public' actor, which sets
// nothing, so they see exactly what an anonymous visitor may see.
//
// Quota, deadlines, status flow and shop ownership are enforced by the database (claim_bazaar_booth locks the event row
// FOR UPDATE before counting). This module does not re-implement those rules.
import type { SQL } from 'bun'
import type { BazaarInput, BazaarRow, BoothRow, PublicShop } from './bazaar-days'

export type Actor = { kind: 'public' } | { kind: 'seller' | 'staff'; id: string }

export interface BazaarTx {
  /** Published and cancelled days starting in [from, to); staff also see drafts, optionally filtered by status. */
  days(range: { from: Date; to: Date; status?: string | null }): Promise<BazaarRow[]>
  /** The first published day that has not ended. */
  nextDay(now: Date): Promise<BazaarRow | null>
  /** By id or slug (RLS hides drafts from non-staff). `lock` takes the row lock for an edit. */
  day(idOrSlug: string, lock?: boolean): Promise<BazaarRow | null>
  /** Whether migration 0020 (description, cancel_reason) is applied. Writes name those columns only when it is. */
  hasDetails(): Promise<boolean>
  insertDay(id: string, input: BazaarInput, details: boolean): Promise<BazaarRow>
  updateDay(id: string, input: BazaarInput, details: boolean): Promise<BazaarRow>
  /** `cancelReason` is stored only with `details` (0020) and only when cancelling. */
  setStatus(id: string, status: 'published' | 'cancelled', cancelReason?: string | null): Promise<BazaarRow>
  claimedBooths(eventId: string): Promise<PublicShop[]>
  boothsWithShops(eventId: string): Promise<(BoothRow & PublicShop)[]>
  booth(eventId: string, shopId: string): Promise<BoothRow | null>
  boothsOfShop(shopId: string): Promise<{ booth: BoothRow; day: BazaarRow }[]>
  claim(eventId: string, shopId: string): Promise<void>
  withdraw(eventId: string, shopId: string): Promise<void>
  audit(actor: string, action: string): Promise<void>
}

export interface BazaarStore { transaction<T>(actor: Actor, fn: (tx: BazaarTx) => Promise<T>): Promise<T> }

// claimed_count is counted under RLS, which always shows claimed booths, so every caller sees the same number.
// description and cancel_reason (0020) are read through to_jsonb(e), so the same query works before 0020 is applied
// ('' and null then).
const DAY = (tx: any) => tx`e.id, e.slug, e.name, e.theme, e.starts_at, e.ends_at, e.time_zone, e.capacity, e.claim_closes_at,
  e.status, e.created_by, e.created_at, e.updated_at,
  coalesce(to_jsonb(e) ->> 'description', '') as description, to_jsonb(e) ->> 'cancel_reason' as cancel_reason,
  (select count(*)::int from event_booths b where b.event_id = e.id and b.status = 'claimed') as claimed_count`
// The latest withdrawal from the booth history (readable by staff only; null for everyone else).
const WITHDRAWN_AT = (tx: any) => tx`(select max(h.recorded_at) from event_booth_status_history h
  where h.event_id = b.event_id and h.shop_id = b.shop_id and h.to_status = 'withdrawn') as withdrawn_at`

function txApi(tx: any): BazaarTx {
  const one = async (rows: any) => (rows[0] ?? null)
  const reload = async (id: string) => (await one(await tx`select ${DAY(tx)} from bazaar_events e where e.id = ${id}`)) as BazaarRow
  return {
    async days({ from, to, status }) {
      return [...await tx`select ${DAY(tx)} from bazaar_events e
        where e.starts_at >= ${from} and e.starts_at < ${to} ${status ? tx`and e.status = ${status}` : tx``}
        order by e.starts_at, e.id`]
    },
    async nextDay(now) {
      return one(await tx`select ${DAY(tx)} from bazaar_events e where e.status = 'published' and e.ends_at > ${now}
        order by e.starts_at, e.id limit 1`)
    },
    async day(idOrSlug, lock = false) {
      return one(await tx`select ${DAY(tx)} from bazaar_events e where (e.id = ${idOrSlug} or e.slug = ${idOrSlug})
        ${lock ? tx`for update of e` : tx``}`)
    },
    async hasDetails() {
      const [{ ok }] = await tx`select exists(select 1 from pg_attribute where attrelid = 'bazaar_events'::regclass
        and attname = 'cancel_reason' and not attisdropped) as ok`
      return ok === true
    },
    async insertDay(id, i, details) {
      if (details) await tx`insert into bazaar_events (id, slug, name, theme, starts_at, ends_at, time_zone, capacity, claim_closes_at, description)
        values (${id}, ${i.slug}, ${i.name}, ${i.theme}, ${i.starts_at}, ${i.ends_at}, ${i.time_zone}, ${i.capacity}, ${i.claim_closes_at}, ${i.description})`
      else await tx`insert into bazaar_events (id, slug, name, theme, starts_at, ends_at, time_zone, capacity, claim_closes_at)
        values (${id}, ${i.slug}, ${i.name}, ${i.theme}, ${i.starts_at}, ${i.ends_at}, ${i.time_zone}, ${i.capacity}, ${i.claim_closes_at})`
      return reload(id)
    },
    async updateDay(id, i, details) {
      await tx`update bazaar_events set slug = ${i.slug}, name = ${i.name}, theme = ${i.theme}, starts_at = ${i.starts_at},
        ends_at = ${i.ends_at}, time_zone = ${i.time_zone}, capacity = ${i.capacity}, claim_closes_at = ${i.claim_closes_at}
        ${details ? tx`, description = ${i.description}` : tx``}
        where id = ${id}`
      return reload(id)
    },
    async setStatus(id, status, cancelReason = null) {
      if (status === 'cancelled' && cancelReason) await tx`update bazaar_events set status = ${status}, cancel_reason = ${cancelReason} where id = ${id}`
      else await tx`update bazaar_events set status = ${status} where id = ${id}`
      return reload(id)
    },
    async claimedBooths(eventId) {
      return [...await tx`select s.name as shop_name, s.slug as shop_slug, s.city, s.state, s.logo
        from event_booths b join shops s on s.id = b.shop_id
        where b.event_id = ${eventId} and b.status = 'claimed' order by b.claimed_at, s.name`]
    },
    async boothsWithShops(eventId) {
      return [...await tx`select b.event_id, b.shop_id, b.status, b.claimed_at, ${WITHDRAWN_AT(tx)},
        s.name as shop_name, s.slug as shop_slug, s.city, s.state, s.logo
        from event_booths b join shops s on s.id = b.shop_id where b.event_id = ${eventId} order by b.claimed_at, s.name`]
    },
    async booth(eventId, shopId) {
      return one(await tx`select b.event_id, b.shop_id, b.status, b.claimed_at, ${WITHDRAWN_AT(tx)}
        from event_booths b where b.event_id = ${eventId} and b.shop_id = ${shopId}`)
    },
    async boothsOfShop(shopId) {
      const rows = await tx`select b.event_id, b.shop_id, b.status as booth_status, b.claimed_at, ${WITHDRAWN_AT(tx)}, ${DAY(tx)}
        from event_booths b join bazaar_events e on e.id = b.event_id where b.shop_id = ${shopId} order by e.starts_at, e.id`
      return [...rows].map((r: any) => ({
        booth: { event_id: r.event_id, shop_id: r.shop_id, status: r.booth_status, claimed_at: r.claimed_at, withdrawn_at: r.withdrawn_at },
        day: r as BazaarRow,
      }))
    },
    async claim(eventId, shopId) { await tx`select claim_bazaar_booth(${eventId}, ${shopId})` },
    async withdraw(eventId, shopId) { await tx`select withdraw_bazaar_booth(${eventId}, ${shopId})` },
    async audit(actor, action) { await tx`insert into audit_log (actor, action) values (${actor}, ${action})` },
  }
}

/** A store over any Bun SQL client (the app's own, or a test cluster's vb_app connection). */
export function createBazaarStore(sql: SQL): BazaarStore {
  return {
    transaction: (actor, fn) => sql.begin(async (tx: any) => {
      if (actor.kind !== 'public') {
        await tx`select set_config('vbx.actor', ${actor.id}, true), set_config('vbx.actor_type', ${actor.kind}, true)`
      }
      return fn(txApi(tx))
    }) as Promise<any>,
  }
}
