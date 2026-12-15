// Your Booth › Bazaar Days (Product Audit WP4 "Upcoming shows"): the published Bazaar Days, not yet ended, where a shop
// holds a claimed booth. Read without a vbx actor: row level security (0015-0016) shows published days and claimed
// booths to everyone, which is exactly the public view. Without the Bazaar Day tables (0015 not applied) the list is
// empty, never an error.
import type { SQL } from 'bun'
import { bazaarSummary } from './bazaar-days'

export const SHOP_BAZAAR_DAYS_LIMIT = 4

export async function shopBazaarDays(sql: SQL, shopId: string, now: Date = new Date()) {
  try {
    const rows = await (sql as any)`select e.* from bazaar_events e
      join event_booths b on b.event_id = e.id and b.shop_id = ${shopId} and b.status = 'claimed'
      where e.status = 'published' and e.ends_at > ${now} order by e.starts_at, e.id limit ${SHOP_BAZAAR_DAYS_LIMIT}`
    return rows.map((r: any) => bazaarSummary(r, now))
  } catch (e: any) {
    if (e?.errno === '42P01' || e?.code === '42P01') return []
    throw e
  }
}
