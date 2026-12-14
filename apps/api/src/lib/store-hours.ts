// Live store hours (migration 0017): each shop's weekly schedule of when its maker is at the booth, and the values the
// web and mobile show from it. Everything here is derived on the backend; frontends only display it.
// Stored shape (shops.store_hours): { timeZone: IANA zone, weekly: [{ day: 0-6 (Sunday = 0), opens: "HH:MM", closes: "HH:MM" }],
// closures?: [{ start: "YYYY-MM-DD", end: "YYYY-MM-DD", note }] }. Closures (days off, holidays) are whole days in the shop's
// time zone, both ends included; they live in the same jsonb column, so they need no migration (0017's check allows the key).

export interface StoreHoursWindow { day: number; opens: string; closes: string }
export interface StoreClosure { start: string; end: string; note: string }
export interface StoreHours { timeZone: string; weekly: StoreHoursWindow[]; closures?: StoreClosure[] }

export const DEFAULT_TIME_ZONE = 'America/New_York'
export const EMPTY_STORE_HOURS: StoreHours = { timeZone: DEFAULT_TIME_ZONE, weekly: [], closures: [] }
export const MAX_CLOSURES = 12
/** The longest single closure, in days (a long break is a pause, not a day off). */
export const MAX_CLOSURE_DAYS = 60
export const MAX_CLOSURE_NOTE = 80
/** US time zones a shop can pick (US-based sellers only at launch). */
export const STORE_TIME_ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
  'America/Anchorage', 'Pacific/Honolulu'] as const
export const MAX_WINDOWS_PER_DAY = 3
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const TIME = /^([01]\d|2[0-3]):(00|30)$/

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
const DATE = /^\d{4}-\d{2}-\d{2}$/
/** A real calendar date "YYYY-MM-DD" (rejects 2026-02-30). */
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
const dayNumber = (d: string) => Date.parse(d + 'T00:00:00Z') / 86400e3
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10)
/** Today's date "YYYY-MM-DD" in a time zone. */
export const localDate = (now: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
const sortClosures = (c: StoreClosure[]) => [...c].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))

/**
 * The stored value, or an empty schedule when the column is missing or malformed (never throws on read). Closures that
 * ended before today (in the shop's time zone) are left out: they no longer matter to anyone.
 */
export function readStoreHours(raw: unknown, now: Date = new Date()): StoreHours {
  const v = raw as any
  if (!v || typeof v !== 'object' || !Array.isArray(v.weekly)) return EMPTY_STORE_HOURS
  const timeZone = STORE_TIME_ZONES.includes(v.timeZone) ? v.timeZone : DEFAULT_TIME_ZONE
  const weekly = v.weekly.filter((w: any) => w && Number.isInteger(w.day) && w.day >= 0 && w.day <= 6 && TIME.test(w.opens) && TIME.test(w.closes) && minutes(w.closes) > minutes(w.opens))
    .map((w: any) => ({ day: w.day, opens: w.opens, closes: w.closes }))
  const today = localDate(now, timeZone)
  const closures = (Array.isArray(v.closures) ? v.closures : [])
    .filter((c: any) => c && isDate(c.start) && isDate(c.end) && c.end >= c.start && c.end >= today)
    .map((c: any) => ({ start: c.start, end: c.end, note: typeof c.note === 'string' ? c.note.trim().slice(0, MAX_CLOSURE_NOTE) : '' }))
  return { timeZone, weekly: sortWindows(weekly), closures: sortClosures(closures).slice(0, MAX_CLOSURES) }
}

const sortWindows = (w: StoreHoursWindow[]) => [...w].sort((a, b) => a.day - b.day || minutes(a.opens) - minutes(b.opens))

/**
 * Validates a PUT body. Returns the value to store, or the field errors in the API's 422 `details` shape. `closures` is
 * optional: without it the shop's current closures are kept (`current`), so an older client never wipes them.
 */
export function validateStoreHours(body: any, current: StoreClosure[] = [], now: Date = new Date()): { value: StoreHours } | { details: { field: string; message: string }[] } {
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
  const closures = body?.closures === undefined ? current : validateClosures(body.closures, localDate(now, STORE_TIME_ZONES.includes(timeZone) ? timeZone : DEFAULT_TIME_ZONE), details)
  return details.length ? { details } : { value: { timeZone, weekly: sortWindows(clean), closures: sortClosures(closures) } }
}

/** Days off: whole dates, end on or after start, at most MAX_CLOSURE_DAYS long. Ones that already ended are dropped. */
function validateClosures(list: any, today: string, details: { field: string; message: string }[]): StoreClosure[] {
  if (!Array.isArray(list)) { details.push({ field: 'closures', message: 'Send your days off as a list' }); return [] }
  const clean: StoreClosure[] = []
  list.forEach((c: any, i: number) => {
    const field = `closures.${i}`
    if (!c || !isDate(c.start)) return details.push({ field: field + '.start', message: 'Choose the first day you’re closed' })
    if (!isDate(c.end)) return details.push({ field: field + '.end', message: 'Choose the last day you’re closed' })
    if (c.end < c.start) return details.push({ field: field + '.end', message: 'The last day must be on or after the first day' })
    if (dayNumber(c.end) - dayNumber(c.start) + 1 > MAX_CLOSURE_DAYS) return details.push({ field: field + '.end', message: `Days off can last up to ${MAX_CLOSURE_DAYS} days` })
    if (c.note != null && typeof c.note !== 'string') return details.push({ field: field + '.note', message: 'Use plain text' })
    const note = String(c.note ?? '').trim()
    if (note.length > MAX_CLOSURE_NOTE) return details.push({ field: field + '.note', message: `Keep the note under ${MAX_CLOSURE_NOTE} characters` })
    if (c.end >= today) clean.push({ start: c.start, end: c.end, note })
  })
  if (clean.length > MAX_CLOSURES) details.push({ field: 'closures', message: `At most ${MAX_CLOSURES} days off at a time` })
  return clean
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
  /** Set while today falls in one of the shop's days off: the note, the last closed day and "Back Sat, Dec 27". */
  closedToday: { note: string; until: string; backOn: string } | null
  /** The next days off that have not started yet (at most one), so a booth can say "Closed Dec 24 – 26". */
  nextClosure: { start: string; end: string; note: string; label: string } | null
}

/** "Sat, Dec 27". */
const dayLabel = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
/** "Dec 24 – 26", "Dec 30 – Jan 2", "Dec 25". */
const rangeLabel = (start: string, end: string) => {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', ...o })
  if (start === end) return f(start, { month: 'short', day: 'numeric' })
  return start.slice(0, 7) === end.slice(0, 7) ? `${f(start, { month: 'short', day: 'numeric' })} – ${f(end, { day: 'numeric' })}` : `${f(start, { month: 'short', day: 'numeric' })} – ${f(end, { month: 'short', day: 'numeric' })}`
}

export function storeHoursStatus(hours: StoreHours, now: Date = new Date()): StoreHoursStatus {
  const { day, minute } = localNow(now, hours.timeZone)
  const date = localDate(now, hours.timeZone), closures = hours.closures ?? []
  const current = closures.find((c) => c.start <= date && c.end >= date)
  const next = closures.find((c) => c.start > date)
  const nextClosure = next ? { start: next.start, end: next.end, note: next.note, label: rangeLabel(next.start, next.end) } : null
  if (current) {
    // Back on the day after the last closed day, or after a following closure that starts right then.
    let until = current.end
    for (const c of closures) if (c.start <= addDays(until, 1) && c.end > until) until = c.end
    const after = closures.find((c) => c.start > until) ?? null
    return { openNow: false, hoursToday: null, opensNext: null, closedToday: { note: current.note, until, backOn: dayLabel(addDays(until, 1)) },
      nextClosure: after ? { start: after.start, end: after.end, note: after.note, label: rangeLabel(after.start, after.end) } : null }
  }
  const today = hours.weekly.filter((w) => w.day === day)
  if (!today.length) return { openNow: false, hoursToday: null, opensNext: null, closedToday: null, nextClosure }
  const zone = zoneLabel(hours.timeZone)
  const openNow = today.some((w) => minute >= minutes(w.opens) && minute < minutes(w.closes))
  const later = today.find((w) => minutes(w.opens) > minute)
  return {
    openNow,
    hoursToday: today.map((w) => `${clock(w.opens)} – ${clock(w.closes)}`).join(', ') + ' ' + zone,
    opensNext: !openNow && later ? `${clock(later.opens)} ${zone}` : null,
    closedToday: null, nextClosure,
  }
}

/** Sort key for "store hours today": open booths first, then by the next opening time, booths already closed last. */
export function todayOrder(hours: StoreHours, now: Date = new Date()) {
  const s = storeHoursStatus(hours, now)
  if (s.openNow) return 0
  if (s.closedToday) return 10_000
  const { day, minute } = localNow(now, hours.timeZone)
  const later = hours.weekly.find((w) => w.day === day && minutes(w.opens) > minute)
  return later ? 1 + (minutes(later.opens) - minute) : 10_000
}
