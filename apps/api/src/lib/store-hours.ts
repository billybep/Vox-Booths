// Live store hours (migration 0017): each shop's weekly schedule of when its maker is at the booth, and the values the
// web and mobile show from it. Everything here is derived on the backend; frontends only display it.
// Stored shape (shops.store_hours): { timeZone: IANA zone, weekly: [{ day: 0-6 (Sunday = 0), opens: "HH:MM", closes: "HH:MM" }] }.

export interface StoreHoursWindow { day: number; opens: string; closes: string }
export interface StoreHours { timeZone: string; weekly: StoreHoursWindow[] }

export const DEFAULT_TIME_ZONE = 'America/New_York'
export const EMPTY_STORE_HOURS: StoreHours = { timeZone: DEFAULT_TIME_ZONE, weekly: [] }
/** US time zones a shop can pick (US-based sellers only at launch). */
export const STORE_TIME_ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
  'America/Anchorage', 'Pacific/Honolulu'] as const
export const MAX_WINDOWS_PER_DAY = 3
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const TIME = /^([01]\d|2[0-3]):(00|30)$/

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** The stored value, or an empty schedule when the column is missing or malformed (never throws on read). */
export function readStoreHours(raw: unknown): StoreHours {
  const v = raw as any
  if (!v || typeof v !== 'object' || !Array.isArray(v.weekly)) return EMPTY_STORE_HOURS
  const timeZone = STORE_TIME_ZONES.includes(v.timeZone) ? v.timeZone : DEFAULT_TIME_ZONE
  const weekly = v.weekly.filter((w: any) => w && Number.isInteger(w.day) && w.day >= 0 && w.day <= 6 && TIME.test(w.opens) && TIME.test(w.closes) && minutes(w.closes) > minutes(w.opens))
    .map((w: any) => ({ day: w.day, opens: w.opens, closes: w.closes }))
  return { timeZone, weekly: sortWindows(weekly) }
}

const sortWindows = (w: StoreHoursWindow[]) => [...w].sort((a, b) => a.day - b.day || minutes(a.opens) - minutes(b.opens))

/** Validates a PUT body. Returns the value to store, or the field errors in the API's 422 `details` shape. */
export function validateStoreHours(body: any): { value: StoreHours } | { details: { field: string; message: string }[] } {
  const details: { field: string; message: string }[] = []
  const timeZone = body?.timeZone ?? DEFAULT_TIME_ZONE
  if (!STORE_TIME_ZONES.includes(timeZone)) details.push({ field: 'timeZone', message: 'Choose a US time zone' })
  const weekly = body?.weekly
  if (!Array.isArray(weekly)) return { details: [...details, { field: 'weekly', message: 'Send your weekly hours as a list' }] }
  if (weekly.length > 7 * MAX_WINDOWS_PER_DAY) details.push({ field: 'weekly', message: `At most ${MAX_WINDOWS_PER_DAY} time slots a day` })
  const clean: StoreHoursWindow[] = []
  weekly.forEach((w: any, i: number) => {
    const field = `weekly.${i}`
    if (!w || !Number.isInteger(w.day) || w.day < 0 || w.day > 6) return details.push({ field: field + '.day', message: 'Choose a day of the week' })
    if (!TIME.test(String(w.opens))) return details.push({ field: field + '.opens', message: 'Use a time on the hour or half hour' })
    if (!TIME.test(String(w.closes))) return details.push({ field: field + '.closes', message: 'Use a time on the hour or half hour' })
    if (minutes(w.closes) <= minutes(w.opens)) return details.push({ field: field + '.closes', message: 'Closing time must be after opening time' })
    clean.push({ day: w.day, opens: w.opens, closes: w.closes })
  })
  for (let d = 0; d < 7; d++) {
    const day = sortWindows(clean.filter((w) => w.day === d))
    if (day.length > MAX_WINDOWS_PER_DAY) details.push({ field: 'weekly', message: `${DAY_NAMES[d]}: at most ${MAX_WINDOWS_PER_DAY} time slots` })
    for (let i = 1; i < day.length; i++) if (minutes(day[i]!.opens) < minutes(day[i - 1]!.closes)) {
      details.push({ field: 'weekly', message: `${DAY_NAMES[d]}: time slots overlap` }); break
    }
  }
  return details.length ? { details } : { value: { timeZone, weekly: sortWindows(clean) } }
}

/** Day of week (0-6) and minutes since midnight of an instant in a time zone. */
function localNow(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)!.value
  return { day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')), minute: Number(get('hour')) * 60 + Number(get('minute')) }
}

/** "10 AM", "2:30 PM". */
const clock = (hhmm: string) => {
  const h = Number(hhmm.slice(0, 2)), m = hhmm.slice(3, 5), h12 = h % 12 || 12
  return `${h12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'AM' : 'PM'}`
}
/** "ET", "CT", "MT", "PT", "AKT", "HT" (the same label all year, like the Bazaar Day pages). */
const zoneLabel = (tz: string) => ({ 'America/New_York': 'ET', 'America/Chicago': 'CT', 'America/Denver': 'MT', 'America/Phoenix': 'MT',
  'America/Los_Angeles': 'PT', 'America/Anchorage': 'AKT', 'Pacific/Honolulu': 'HT' } as Record<string, string>)[tz] || 'ET'

export interface StoreHoursStatus {
  /** True while the current time is inside one of today's windows, in the shop's time zone. */
  openNow: boolean
  /** Today's windows, e.g. "10 AM – 2 PM ET" or "10 AM – 12 PM, 3 – 5 PM ET"; null when the booth has no hours today. */
  hoursToday: string | null
  /** When the booth opens next today, e.g. "3 PM ET"; null when open now or no later window today. */
  opensNext: string | null
}

export function storeHoursStatus(hours: StoreHours, now: Date = new Date()): StoreHoursStatus {
  const { day, minute } = localNow(now, hours.timeZone)
  const today = hours.weekly.filter((w) => w.day === day)
  if (!today.length) return { openNow: false, hoursToday: null, opensNext: null }
  const zone = zoneLabel(hours.timeZone)
  const openNow = today.some((w) => minute >= minutes(w.opens) && minute < minutes(w.closes))
  const later = today.find((w) => minutes(w.opens) > minute)
  return {
    openNow,
    hoursToday: today.map((w) => `${clock(w.opens)} – ${clock(w.closes)}`).join(', ') + ' ' + zone,
    opensNext: !openNow && later ? `${clock(later.opens)} ${zone}` : null,
  }
}

/** Sort key for "store hours today": open booths first, then by the next opening time, booths already closed last. */
export function todayOrder(hours: StoreHours, now: Date = new Date()) {
  const s = storeHoursStatus(hours, now)
  if (s.openNow) return 0
  const { day, minute } = localNow(now, hours.timeZone)
  const later = hours.weekly.find((w) => w.day === day && minutes(w.opens) > minute)
  return later ? 1 + (minutes(later.opens) - minute) : 10_000
}
