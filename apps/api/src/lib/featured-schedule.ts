// Scheduled featured slots (Product Audit WP10). Marketplace Admin schedules a shop or a product for the home page
// between two times; while a slot is running it is shown ahead of the standing picks (featuredShopIds,
// featuredProductIds, or shops marked Featured). Stored in the settings table under `featuredSchedule`, so it needs
// no migration. Only approved shops and live listings are ever shown, whatever the schedule says.

export const FEATURED_LIMITS = { maxSlots: 24, maxDays: 90, maxIdLength: 64 } as const
export type FeaturedKind = 'shop' | 'product'
export interface FeaturedSlot { kind: FeaturedKind; targetId: string; startsAt: string; endsAt: string }

const KINDS: FeaturedKind[] = ['shop', 'product']
const isoTime = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null)

/** Field errors for PUT /api/admin/settings `featuredSchedule` (empty when valid). Fields: featuredSchedule, featuredSchedule.N.field. */
export function featuredScheduleErrors(value: unknown): { field: string; message: string }[] {
  if (!Array.isArray(value)) return [{ field: 'featuredSchedule', message: 'Send a list of featured slots' }]
  if (value.length > FEATURED_LIMITS.maxSlots) return [{ field: 'featuredSchedule', message: `Schedule at most ${FEATURED_LIMITS.maxSlots} featured slots` }]
  const out: { field: string; message: string }[] = []
  value.forEach((s: any, i) => {
    const f = (k: string) => `featuredSchedule.${i}.${k}`
    if (!s || typeof s !== 'object' || Array.isArray(s)) return out.push({ field: `featuredSchedule.${i}`, message: 'Each slot needs a kind, an id and two times' })
    if (!KINDS.includes(s.kind)) out.push({ field: f('kind'), message: 'Choose a shop or a product' })
    if (typeof s.targetId !== 'string' || !s.targetId.trim() || s.targetId.length > FEATURED_LIMITS.maxIdLength) out.push({ field: f('targetId'), message: 'Choose what to feature' })
    const start = isoTime(s.startsAt), end = isoTime(s.endsAt)
    if (start == null) out.push({ field: f('startsAt'), message: 'Enter a start date and time' })
    if (end == null) out.push({ field: f('endsAt'), message: 'Enter an end date and time' })
    if (start != null && end != null) {
      if (end <= start) out.push({ field: f('endsAt'), message: 'The end must be after the start' })
      else if (end - start > FEATURED_LIMITS.maxDays * 86_400_000) out.push({ field: f('endsAt'), message: `A slot can run at most ${FEATURED_LIMITS.maxDays} days` })
    }
  })
  return out
}

/** The stored schedule, made safe: malformed entries are dropped. */
export function readFeaturedSchedule(value: unknown): FeaturedSlot[] {
  if (!Array.isArray(value)) return []
  return value.filter((s) => featuredScheduleErrors([s]).length === 0)
    .map((s: any) => ({ kind: s.kind, targetId: s.targetId.trim(), startsAt: new Date(s.startsAt).toISOString(), endsAt: new Date(s.endsAt).toISOString() }))
}

/** Ids of one kind whose slot is running at `now`, earliest start first, without repeats. */
export function activeFeatured(schedule: FeaturedSlot[], kind: FeaturedKind, now: number): string[] {
  const ids = schedule.filter((s) => s.kind === kind && Date.parse(s.startsAt) <= now && now < Date.parse(s.endsAt))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)).map((s) => s.targetId)
  return [...new Set(ids)]
}

/** Scheduled ids first (in schedule order), then the standing picks that aren't already shown. */
export function mergeFeatured<T extends { id: string }>(scheduledIds: string[], scheduled: T[], standing: T[]): T[] {
  const byId = new Map(scheduled.map((x) => [x.id, x]))
  const first = scheduledIds.map((id) => byId.get(id)).filter(Boolean) as T[]
  const seen = new Set(first.map((x) => x.id))
  return [...first, ...standing.filter((x) => !seen.has(x.id))]
}
