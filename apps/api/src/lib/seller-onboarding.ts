// My Shop Dashboard: the booth launch checklist and the audience summary (Product Audit WP3 and WP9). Derived on the
// backend from data the API already has; the web only displays it. No money here.
import type { SQL } from 'bun'
import { MIN_LISTING_PHOTOS } from '@voxbazaar/shared'
import { readStoreHours, storeHoursStatus } from './store-hours'
import { locationMissing } from './seller-signup'

/** The launch steps, in the order a new maker does them (PDF onboarding steps 2-6; `plan` is Starter or Premium Booth). */
export const ONBOARDING_STEPS = ['booth', 'verification', 'payouts', 'plan', 'product', 'storeHours', 'bazaarDay'] as const
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number]

/** A product needs at least this many photos for the "first product" step (PDF: guided photo checklist, 3 minimum). */
export const MIN_PRODUCT_PHOTOS = MIN_LISTING_PHOTOS

/** What a booth needs before it launches (WP4): branding plus a tagline and an About the Maker story (`shops.story`). */
export const BOOTH_PROFILE_FIELDS = ['logo', 'cover', 'tagline', 'story'] as const
export type BoothProfileField = (typeof BOOTH_PROFILE_FIELDS)[number]
type BoothProfile = Partial<Record<BoothProfileField, string | null>>

/** The booth profile fields still empty (blank text counts as empty), in BOOTH_PROFILE_FIELDS order. */
export function boothProfileMissing(shop: BoothProfile & { city?: unknown; state?: unknown }): (BoothProfileField | 'location')[] {
  const missing: (BoothProfileField | 'location')[] = BOOTH_PROFILE_FIELDS.filter((k) => { const v = shop[k]; return typeof v !== 'string' || v.trim() === '' })
  // Quick signup (lib/seller-signup.ts) leaves city and state blank; only flagged when the shop row carries them.
  if (('city' in shop || 'state' in shop) && locationMissing(shop)) missing.push('location')
  return missing
}

export interface OnboardingInput {
  shop: BoothProfile & { city?: unknown; state?: unknown }
  verificationStatus: string | null | undefined
  payoutStatus: string | null | undefined
  /** Image counts of the shop's published products. */
  publishedPhotoCounts: number[]
  storeHoursWindows: number
  /** True once the shop has claimed a booth at any published Bazaar Day, past or upcoming: the step stays done. */
  hasBooth: boolean
  /** True while a published Bazaar Day still takes booth claims. Without one (and without a booth) the step is left out. */
  bazaarDayOpen: boolean
  /** Seller plans (lib/subscriptions.ts). The step is left out while Premium isn't offered and no plan was chosen. */
  plan?: { available: boolean; chosen: boolean }
}

export function onboardingChecklist(i: OnboardingInput) {
  const missing = boothProfileMissing(i.shop)
  const done: Record<OnboardingStep, boolean> = {
    booth: missing.length === 0,
    verification: ['submitted', 'verified'].includes(String(i.verificationStatus)),
    payouts: i.payoutStatus === 'active',
    product: i.publishedPhotoCounts.some((n) => n >= MIN_PRODUCT_PHOTOS),
    plan: !!i.plan?.chosen,
    storeHours: i.storeHoursWindows > 0,
    bazaarDay: i.hasBooth,
  }
  const steps = ONBOARDING_STEPS.filter((key) => (key !== 'bazaarDay' || i.hasBooth || i.bazaarDayOpen) && (key !== 'plan' || !!i.plan?.available || !!i.plan?.chosen)).map((key) => (key === 'booth' ? { key, done: done[key], missing } : { key, done: done[key] }))
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length, next: steps.find((s) => !s.done)?.key ?? null }
}

/** Buyers (by email, as orders store them) of this shop's paid orders: how many, and how many came back. */
export function buyerCounts(orderEmails: string[]) {
  const counts = new Map<string, number>()
  for (const e of orderEmails) { const k = e.trim().toLowerCase(); if (k) counts.set(k, (counts.get(k) ?? 0) + 1) }
  return { buyers: counts.size, repeatBuyers: [...counts.values()].filter((n) => n > 1).length }
}

/**
 * The dashboard's checklist, "today" and follower figures for one shop (the caller's own, from the session).
 * Bazaar Days are read without a vbx actor: row level security (0015-0016) shows published days and claimed booths,
 * which is exactly what counts here. Followers come from migration 0018: without it they are null (unknown), not an error.
 */
export async function dashboardExtras(sql: SQL, shop: any, products: any[], verificationStatus: string | undefined, payoutStatus: string | undefined, now = new Date(), plan?: { available: boolean; chosen: boolean }) {
  const q = sql as any
  const hours = readStoreHours(shop.store_hours)
  const [nextDay] = await q`select e.slug, e.name, e.starts_at, e.claim_closes_at,
      exists(select 1 from event_booths b where b.event_id = e.id and b.shop_id = ${shop.id} and b.status = 'claimed') as claimed
    from bazaar_events e where e.status = 'published' and e.ends_at > ${now} order by e.starts_at, e.id limit 1`
  const [{ booked }] = await q`select exists(select 1 from event_booths b join bazaar_events e on e.id = b.event_id
    where b.shop_id = ${shop.id} and b.status = 'claimed' and e.status = 'published') as booked`
  const onboarding = onboardingChecklist({
    shop: { logo: shop.logo, cover: shop.cover, tagline: shop.tagline, story: shop.story }, verificationStatus, payoutStatus,
    publishedPhotoCounts: products.filter((p) => p.status === 'published').map((p) => (Array.isArray(p.images) ? p.images.length : 0)),
    storeHoursWindows: hours.weekly.length, hasBooth: booked === true,
    bazaarDayOpen: !!nextDay && new Date(nextDay.claim_closes_at) > now, plan,
  })
  let followers: { total: number; new30d: number } | null = null
  try {
    const [f] = await q`select count(*)::int as total, count(*) filter (where f.created_at > ${new Date(now.getTime() - 30 * 86400e3)})::int as new30d
      from shop_follows f join users u on u.id = f.user_id where f.shop_id = ${shop.id} and u.status = 'active'`
    followers = { total: f.total, new30d: f.new30d }
  } catch (e: any) { if (e?.errno !== '42P01' && e?.code !== '42P01') throw e }
  const today = {
    storeHours: storeHoursStatus(hours, now), hasStoreHours: hours.weekly.length > 0,
    nextBazaarDay: nextDay ? { slug: nextDay.slug, name: nextDay.name, startsAt: new Date(nextDay.starts_at).toISOString(),
      claimClosesAt: new Date(nextDay.claim_closes_at).toISOString(), boothClaimed: nextDay.claimed === true } : null,
  }
  return { onboarding, today, followers }
}
