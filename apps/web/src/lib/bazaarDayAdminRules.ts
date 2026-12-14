// Marketplace Admin › Bazaar Days: the pure rules for the schedule form. Mirrors the database rules in #115
// (bazaar_events): end after start, capacity > 0, claim deadline before the start, slug format. No network here.
// Staff enter times in ET (America/New_York, the Bazaar Day's zone); the API receives UTC ISO strings.
import type { BazaarDay, BazaarDayStatus } from './bazaarDayRules'

export const BAZAAR_TIME_ZONE = 'America/New_York'
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const LIMITS = { name: 80, theme: 60, description: 1000, slugMin: 3, slugMax: 60, capacityMax: 500 } as const
/** Voxlumedia plans about four Bazaar Days a month; the list hints when fewer are published. */
export const PLANNED_PER_MONTH = 4

/** A Bazaar Day as Marketplace Admin sees it (GET /api/admin/bazaar-days…). */
export interface AdminBazaarDay extends BazaarDay {
  /** Public plain text (migration 0020); '' when none. */
  description: string
  /** Why Marketplace Admin cancelled it (0020, staff-facing). null for days cancelled before 0020: the reason is in the audit log. */
  cancelReason: string | null
  createdBy: string | null
}

/** A booth in the admin booths list: public shop info only (never email or address). */
export interface AdminBooth {
  id: string
  bazaarDayId: string
  shopId: string
  shopName: string
  shopSlug: string
  city: string
  state: string
  status: 'claimed' | 'withdrawn'
  claimedAt: string
  withdrawnAt: string | null
  /** Set when Marketplace Admin removed the booth. */
  removedReason: string | null
}

/** Body of POST /api/admin/bazaar-days and PUT /api/admin/bazaar-days/:id. */
export interface BazaarDayInput {
  name: string
  slug: string
  theme: string | null
  /** '' for none. */
  description: string
  startsAt: string
  endsAt: string
  timeZone: string
  capacity: number
  claimClosesAt: string | null
}

/** What the form holds: dates and times as staff type them, in ET. */
export interface BazaarDayForm {
  name: string
  slug: string
  theme: string
  description: string
  date: string        // YYYY-MM-DD (ET)
  startTime: string   // HH:MM (ET, 24 h)
  endTime: string
  capacity: string
  claimDate: string   // optional deadline, ET
  claimTime: string
}

export const EMPTY_FORM: BazaarDayForm = { name: '', slug: '', theme: '', description: '', date: '', startTime: '10:00', endTime: '16:00', capacity: '24', claimDate: '', claimTime: '' }

/** "Spring Makers Bazaar!" → "spring-makers-bazaar" (lowercase letters, digits and single hyphens). */
export function slugify(text: string): string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, LIMITS.slugMax).replace(/-+$/, '')
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/, TIME = /^(\d{2}):(\d{2})$/

/** The UTC instant of a wall-clock date and time in a zone (handles EST/EDT). null when the input is not a real date/time. */
export function zonedToUtc(date: string, time: string, timeZone: string = BAZAAR_TIME_ZONE): Date | null {
  const d = DATE.exec(date), t = TIME.exec(time)
  if (!d || !t) return null
  const [y, mo, da, h, mi] = [+d[1], +d[2], +d[3], +t[1], +t[2]]
  if (mo < 1 || mo > 12 || da < 1 || da > new Date(Date.UTC(y, mo, 0)).getUTCDate() || h > 23 || mi > 59) return null
  const wanted = Date.UTC(y, mo - 1, da, h, mi)
  let guess = wanted
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]))
    guess += wanted - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute)
  }
  return new Date(guess)
}

/** The ET date ("YYYY-MM-DD") and time ("HH:MM") of an ISO instant, for filling the form. */
export function utcToZoned(iso: string | null | undefined, timeZone: string = BAZAAR_TIME_ZONE): { date: string; time: string } {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return { date: '', time: '' }
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}

export function formFromDay(day: AdminBazaarDay): BazaarDayForm {
  // The API stores "claims stay open until the start" as claimClosesAt = startsAt; the form shows that as empty.
  const untilStart = !day.claimClosesAt || Date.parse(day.claimClosesAt) === Date.parse(day.startsAt)
  const s = utcToZoned(day.startsAt, day.timeZone), e = utcToZoned(day.endsAt, day.timeZone), c = utcToZoned(untilStart ? null : day.claimClosesAt, day.timeZone)
  return { name: day.name, slug: day.slug, theme: day.theme ?? '', description: day.description ?? '', date: s.date, startTime: s.time, endTime: e.time,
    capacity: String(day.capacity), claimDate: c.date, claimTime: c.time }
}

export type FormErrors = Partial<Record<keyof BazaarDayForm, string>>

/**
 * Checks the form the way the database will, so staff see problems on the fields before saving. `existing` is the
 * Bazaar Day being edited: once published, capacity cannot drop below the booths already claimed.
 */
export function validateForm(f: BazaarDayForm, existing?: Pick<AdminBazaarDay, 'status' | 'claimedCount'> | null): { errors: FormErrors; input: BazaarDayInput | null } {
  const errors: FormErrors = {}
  const name = f.name.trim(), slug = f.slug.trim(), theme = f.theme.trim(), description = f.description.trim()
  if (name.length < 2) errors.name = 'Enter a name (at least 2 characters).'
  else if (name.length > LIMITS.name) errors.name = `Use at most ${LIMITS.name} characters.`
  if (!slug) errors.slug = 'Enter a web address name.'
  else if (!SLUG_PATTERN.test(slug)) errors.slug = 'Use lowercase letters, numbers and single hyphens, for example december-makers-day.'
  else if (slug.length < LIMITS.slugMin || slug.length > LIMITS.slugMax) errors.slug = `Use ${LIMITS.slugMin} to ${LIMITS.slugMax} characters.`
  if (theme.length > LIMITS.theme) errors.theme = `Use at most ${LIMITS.theme} characters.`
  if (description.length > LIMITS.description) errors.description = `Use at most ${LIMITS.description} characters.`

  const start = zonedToUtc(f.date, f.startTime), end = zonedToUtc(f.date, f.endTime)
  if (!DATE.test(f.date) || !zonedToUtc(f.date, '12:00')) errors.date = 'Choose the date.'
  else {
    if (!start) errors.startTime = 'Enter the start time.'
    if (!end) errors.endTime = 'Enter the end time.'
    else if (start && end.getTime() <= start.getTime()) errors.endTime = 'The end time must be after the start time.'
  }

  const cap = f.capacity.trim()
  const capacity = /^\d+$/.test(cap) ? Number(cap) : NaN
  if (!Number.isInteger(capacity) || capacity < 1) errors.capacity = 'Enter a whole number of booths, at least 1.'
  else if (capacity > LIMITS.capacityMax) errors.capacity = `Use at most ${LIMITS.capacityMax} booths.`
  else if (existing && existing.status !== 'draft' && capacity < existing.claimedCount) errors.capacity = `${existing.claimedCount} booths are already claimed, so capacity can’t be lower than ${existing.claimedCount}.`

  let claimClosesAt: string | null = null
  if (f.claimDate || f.claimTime) {
    const c = zonedToUtc(f.claimDate, f.claimTime)
    if (!c) errors[f.claimDate ? 'claimTime' : 'claimDate'] = 'Enter both the date and the time, or leave both empty.'
    else if (start && c.getTime() >= start.getTime()) errors.claimDate = 'The claim deadline must be before the Bazaar Day starts.'
    else claimClosesAt = c.toISOString()
  }

  if (Object.keys(errors).length) return { errors, input: null }
  return { errors, input: { name, slug, theme: theme || null, description, startsAt: start!.toISOString(), endsAt: end!.toISOString(), timeZone: BAZAAR_TIME_ZONE, capacity, claimClosesAt } }
}

/** Server 422 details → form fields (API field names to the form's). */
const FIELD_MAP: Record<string, keyof BazaarDayForm> = {
  name: 'name', slug: 'slug', theme: 'theme', description: 'description', startsAt: 'startTime', endsAt: 'endTime', timeZone: 'date',
  capacity: 'capacity', claimClosesAt: 'claimDate',
}
export function serverFieldErrors(error: any): FormErrors {
  const out: FormErrors = {}
  for (const d of error?.details || []) { const k = FIELD_MAP[d?.field]; if (k && d?.message && !out[k]) out[k] = d.message }
  return out
}

/** The status changes Marketplace Admin can make. Published and cancelled never go back to draft. */
export const TRANSITIONS: Record<BazaarDayStatus, BazaarDayStatus[]> = { draft: ['published', 'cancelled'], published: ['cancelled'], cancelled: [] }
export const canTransition = (from: BazaarDayStatus, to: BazaarDayStatus) => TRANSITIONS[from]?.includes(to) ?? false

export const STATUS_LABEL: Record<BazaarDayStatus, string> = { draft: 'Draft', published: 'Published', cancelled: 'Cancelled' }

/** A friendly sentence for a failed admin request. 422 field errors are shown on the fields instead. */
export function adminErrorMessage(error: any): string {
  switch (error?.status) {
    case 401: return 'Your admin session has ended. Sign in again to continue.'
    case 403: return 'Your role can’t schedule Bazaar Days. Ask a Super Admin if you need access.'
    case 404: return 'This Bazaar Day no longer exists. It may have been removed.'
    case 409: return error?.message && !/conflict/i.test(error.message) ? error.message : 'Someone changed this Bazaar Day at the same time. Reload to see the latest version, then try again.'
    case 422: return 'Please check the highlighted fields.'
    case 429: return 'Too many changes in a short time. Wait a minute, then try again.'
    case 503: return error?.code === 'BAZAAR_DETAILS_UNAVAILABLE' ? 'Descriptions can’t be saved yet. Clear the description and save again.' : 'The service is busy. Please try again in a minute.'
    default: return 'Something went wrong. Please try again.'
  }
}

/** Published Bazaar Days in a list, for the "fewer than 4" hint. */
export const publishedCount = (days: Pick<BazaarDay, 'status'>[]) => days.filter((d) => d.status === 'published').length
