/**
 * Homepage Bazaar Day data. Bazaar Days and store hours come from the API; the hero maker is still
 * TEMPORARY mock data (no API yet). The shape (HomepageBazaarData) stays when those get an API.
 * Shops are referenced by slug and joined with real /api/shops data on the page, so unknown slugs are skipped.
 * No prices here: prices only ever come from the backend.
 */
import { api } from '../../api'
import { dayWhen, getBazaarDays, getNextBazaarDay, monthKey, type BazaarDay } from '../bazaarDays'

export interface BazaarEvent {
  id: string
  name: string
  /** ISO timestamps. */
  startsAt: string
  endsAt: string
  /** Display label from the backend, e.g. "10 am – 4 pm ET". */
  timeLabel: string
  boothCount: number
  blurb?: string
  /** Links that will exist once the Bazaar Day pages ship; null hides the button. */
  boothMapUrl?: string | null
  calendarUrl?: string | null
}

export interface LiveBooth {
  shopSlug: string
  /** What the maker is doing right now, e.g. "Throwing mugs". */
  activity: string
}

export interface StoreHours {
  shopSlug: string
  /** Display label, e.g. "10 am – 2 pm ET". */
  hoursLabel: string
  /** Display label for when the booth goes live next, e.g. "2 pm ET". */
  opensLabel: string
  liveNow: boolean
}

export interface HeroMaker {
  shopSlug: string
  photo: string
  alt: string
}

export interface HomepageBazaarData {
  nextEvent: BazaarEvent | null
  heroMaker: HeroMaker | null
  /** Up to 3 booths that are live right now. */
  liveBooths: LiveBooth[]
  /** This month's Bazaar Days, in date order. */
  monthEvents: BazaarEvent[]
  storeHoursToday: StoreHours[]
}

/** "10 AM – 4 PM ET" from dayWhen's "Sat, Dec 12 · 10 AM – 4 PM ET". */
const timeOnly = (day: BazaarDay) => { const w = dayWhen(day); const i = w.indexOf(' · '); return i < 0 ? w : w.slice(i + 3) }

/** A published Bazaar Day from the API in the shape the homepage sections render. */
export function toHomepageEvent(day: BazaarDay): BazaarEvent {
  return {
    id: day.id,
    name: day.name,
    startsAt: day.startsAt,
    endsAt: day.endsAt,
    timeLabel: timeOnly(day),
    boothCount: day.claimedCount,
    blurb: day.theme ?? undefined,
    boothMapUrl: null,
    calendarUrl: null,
  }
}

/** One row of GET /api/store-hours/today (migration 0017). */
export interface StoreHoursToday { shop: { slug: string }; openNow: boolean; hoursToday: string | null; opensNext: string | null }

export function toStoreHours(h: StoreHoursToday): StoreHours {
  return { shopSlug: h.shop.slug, hoursLabel: h.hoursToday ?? '', opensLabel: h.opensNext ?? '', liveNow: h.openNow }
}

// Bazaar Days (GET /api/bazaar-days/next and ?month=) and store hours (GET /api/store-hours/today) come from the API.
// Only the hero photo is still mocked below.
export async function getHomepageBazaarData(now: Date = new Date()): Promise<HomepageBazaarData> {
  const [next, month, hours] = await Promise.all([
    getNextBazaarDay().catch((e: any) => { if (e?.status === 404) return null; throw e }),
    getBazaarDays(monthKey(now)),
    // Store hours are optional on the homepage: a failure hides the two sections instead of breaking the page.
    (api.storeHours.today() as Promise<StoreHoursToday[]>).catch(() => [] as StoreHoursToday[]),
  ])
  const monthEvents = [...month].filter((d) => d.status === 'published')
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)).map(toHomepageEvent)
  return {
    nextEvent: next ? toHomepageEvent(next) : null,
    heroMaker: { shopSlug: 'blue-ridge-clayworks', photo: '/images/hero/winter-makers-bazaar.webp', alt: 'A lantern-lit indoor winter makers market: booths of spices, textiles, ceramics and prints under a glass roof, with shoppers browsing' },
    liveBooths: hours.filter((h) => h.openNow).slice(0, 3).map((h) => ({ shopSlug: h.shop.slug, activity: 'Open now' })),
    monthEvents,
    storeHoursToday: hours.map(toStoreHours),
  }
}
