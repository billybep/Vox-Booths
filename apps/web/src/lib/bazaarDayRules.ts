// Bazaar Days in My Shop Dashboard: types and the pure rules behind what the page shows (can I claim? why not?).
// No network and no browser APIs here, so the unit tests import this file directly. Data calls live in ./bazaarDays.ts.
// Times are always shown in the Bazaar Day's own zone (America/New_York, "ET"), never the viewer's.

export type BazaarDayStatus = 'draft' | 'published' | 'cancelled'
export type BazaarDayPhase = 'upcoming' | 'live' | 'ended'
export type BoothStatus = 'claimed' | 'withdrawn'

/** GET /api/bazaar-days, /next and /:idOrSlug (apps/api/src/routes/bazaar-days.ts). */
export interface BazaarDay {
  id: string
  slug: string
  name: string
  theme: string | null
  startsAt: string
  endsAt: string
  timeZone: string
  status: BazaarDayStatus
  /** Derived by the API from startsAt/endsAt; the page re-derives it from the clock so a tab left open stays right. */
  phase: BazaarDayPhase
  capacity: number
  claimedCount: number
  claimClosesAt: string | null
  /** Plain text shown on the public page (migration 0020); '' when none. Older APIs leave it out. */
  description?: string
}

/** The Bazaar Day summary inside each of GET /api/me/bazaar-booths' booths. */
export type BazaarDaySummary = Pick<BazaarDay, 'id' | 'slug' | 'name' | 'startsAt' | 'endsAt' | 'timeZone' | 'phase'> & { status?: BazaarDayStatus }

/** GET /api/me/bazaar-booths: the caller's own booths, each with its Bazaar Day summary. */
export interface MyBooth {
  id: string
  bazaarDayId: string
  status: BoothStatus
  claimedAt: string
  withdrawnAt: string | null
  bazaarDay: BazaarDaySummary
}

export type BlockedReason = 'cancelled' | 'ended' | 'started' | 'shop' | 'closed' | 'full'

export type ClaimState =
  | { kind: 'claimable' }
  | { kind: 'claimed'; canWithdraw: boolean }
  | { kind: 'blocked'; reason: BlockedReason; label: string; message: string; link?: { href: string; label: string } }

/** Short label on the disabled button, and the sentence that explains it. */
export const BLOCKED: Record<BlockedReason, { label: string; message: string; link?: { href: string; label: string } }> = {
  cancelled: { label: 'Cancelled', message: 'This Bazaar Day was cancelled.' },
  ended: { label: 'Ended', message: 'This Bazaar Day has ended.' },
  started: { label: 'Started', message: 'This Bazaar Day has already started, so booths can no longer be claimed.' },
  shop: { label: 'Shop not approved yet', message: 'Your shop must be approved before you can claim a booth.', link: { href: '/studio', label: 'See your shop status' } },
  closed: { label: 'Claiming closed', message: 'The claim deadline has passed.' },
  full: { label: 'Full', message: 'Every booth has been claimed.' },
}

const time = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null }

/** upcoming before startsAt, live until endsAt, then ended. Falls back to the API's phase when a date is unusable. */
export function phaseAt(day: Pick<BazaarDay, 'startsAt' | 'endsAt' | 'phase'>, now: Date = new Date()): BazaarDayPhase {
  const start = time(day.startsAt), end = time(day.endsAt), t = now.getTime()
  if (start == null || end == null) return day.phase
  return t < start ? 'upcoming' : t < end ? 'live' : 'ended'
}

export const boothsLeft = (day: Pick<BazaarDay, 'capacity' | 'claimedCount'>) => Math.max(0, day.capacity - day.claimedCount)
export const boothsLabel = (day: Pick<BazaarDay, 'capacity' | 'claimedCount'>) => `${day.claimedCount}/${day.capacity} booths`

/**
 * What the seller can do for one Bazaar Day. Order matters: a cancelled day says so even if you had a booth;
 * your own claimed booth wins over "Full" (you are one of the full); time-based reasons come before shop status.
 */
export function claimState(day: BazaarDay, opts: { mine?: MyBooth | null; shopApproved: boolean; now?: Date }): ClaimState {
  const now = opts.now ?? new Date()
  const blocked = (reason: BlockedReason): ClaimState => ({ kind: 'blocked', reason, ...BLOCKED[reason] })
  if (day.status === 'cancelled') return blocked('cancelled')
  const phase = phaseAt(day, now)
  if (opts.mine?.status === 'claimed') return { kind: 'claimed', canWithdraw: phase === 'upcoming' }
  if (phase === 'ended') return blocked('ended')
  if (phase === 'live') return blocked('started')
  if (!opts.shopApproved) return blocked('shop')
  const closes = time(day.claimClosesAt)
  if (closes != null && now.getTime() >= closes) return blocked('closed')
  if (boothsLeft(day) === 0) return blocked('full')
  return { kind: 'claimable' }
}

// ---------- Dates (always in the Bazaar Day's zone) ----------

const zoneLabel = (timeZone: string, at: Date) => {
  if (timeZone === 'America/New_York') return 'ET'
  try { return new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? timeZone } catch { return timeZone }
}
// `locale` is an Intl locale (the storefront passes useIntlLocale()); dashboards keep the English default.
const fmt = (at: Date, timeZone: string, opts: Intl.DateTimeFormatOptions, locale = 'en-US') => {
  try { return new Intl.DateTimeFormat(locale, { timeZone, ...opts }).format(at) } catch { return new Intl.DateTimeFormat(locale, { timeZone: 'America/New_York', ...opts }).format(at) }
}
const clock = (at: Date, timeZone: string, locale = 'en-US') => fmt(at, timeZone, { hour: 'numeric', minute: '2-digit' }, locale).replace(':00', '')
const arabic = (locale: string) => locale.startsWith('ar')

/** "Sat, Dec 12 · 10 AM – 4 PM ET" (a day that runs past midnight shows both dates). Never blank. */
export function dayWhen(day: Pick<BazaarDay, 'startsAt' | 'endsAt' | 'timeZone'>, locale = 'en-US'): string {
  const start = time(day.startsAt), end = time(day.endsAt)
  if (start == null) return arabic(locale) ? 'سيُعلَن الموعد لاحقًا' : 'Date to be announced'
  const s = new Date(start), tz = day.timeZone || 'America/New_York'
  const date = (d: Date) => fmt(d, tz, { weekday: 'short', month: 'short', day: 'numeric' }, locale)
  const at = (d: Date) => clock(d, tz, locale)
  const comma = arabic(locale) ? '،' : ','
  if (end == null) return `${date(s)} · ${at(s)} ${zoneLabel(tz, s)}`
  const e = new Date(end)
  return date(s) === date(e)
    ? `${date(s)} · ${at(s)} – ${at(e)} ${zoneLabel(tz, s)}`
    : `${date(s)}${comma} ${at(s)} – ${date(e)}${comma} ${at(e)} ${zoneLabel(tz, s)}`
}

/** "Claim by Wed, Dec 9, 11:59 PM ET", or null when there is no deadline besides the start. */
export function claimDeadline(day: Pick<BazaarDay, 'claimClosesAt' | 'timeZone'>, locale = 'en-US'): string | null {
  const t = time(day.claimClosesAt)
  if (t == null) return null
  const d = new Date(t), tz = day.timeZone || 'America/New_York'
  return `${fmt(d, tz, { weekday: 'short', month: 'short', day: 'numeric' }, locale)}${arabic(locale) ? '،' : ','} ${clock(d, tz, locale)} ${zoneLabel(tz, d)}`
}

/** "YYYY-MM" of an instant in America/New_York (the month the API's ?month= means). */
export function monthKey(at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' }).formatToParts(at)
  return `${parts.find((p) => p.type === 'year')!.value}-${parts.find((p) => p.type === 'month')!.value}`
}
export function addMonths(key: string, n: number): string {
  const [y, m] = key.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}
export const monthTitle = (key: string, locale = 'en-US') => { const [y, m] = key.split('-').map(Number); return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15))) }

// ---------- Errors ----------

/** Error codes the Bazaar Day API returns for a claim or withdraw (409, and 403 for the shop), with the sentence the seller sees. */
export const BAZAAR_ERROR_MESSAGES: Record<string, string> = {
  BAZAAR_FULL: 'Every booth has just been claimed. This Bazaar Day is full.',
  BOOTH_ALREADY_CLAIMED: 'Your shop already has a booth at this Bazaar Day.',
  CLAIMING_CLOSED: 'The claim deadline for this Bazaar Day has passed.',
  BAZAAR_STARTED: 'This Bazaar Day has already started, so booths can no longer be claimed or withdrawn.',
  BAZAAR_NOT_PUBLISHED: 'This Bazaar Day is not open for booths.',
  SHOP_NOT_APPROVED: 'Your shop must be approved before you can claim a booth.',
}

/**
 * A friendly sentence for a failed claim or withdraw: the specific message for a known code, otherwise one by
 * status. The page also reloads after any 409, so the card then shows the current reason from claimState.
 */
export function actionErrorMessage(error: any, action: 'claim' | 'withdraw'): string {
  const status = error?.status, known = typeof error?.code === 'string' ? BAZAAR_ERROR_MESSAGES[error.code] : undefined
  if (known && (status === 409 || status === 403)) return known
  if (status === 403) return BLOCKED.shop.message
  if (status === 409) return action === 'claim'
    ? 'This booth can no longer be claimed. The Bazaar Day changed while you were looking; its card now shows why.'
    : 'This booth can no longer be withdrawn because the Bazaar Day has started.'
  if (status === 422) return (error?.details || []).map((d: any) => d?.message).filter(Boolean).join(' ') || error?.message || 'Please check your request and try again.'
  if (status === 429) return 'Too many tries in a short time. Wait a minute, then try again.'
  if (status === 401) return 'Your session ended. Sign in again to continue.'
  if (status === 404) return 'This Bazaar Day is no longer available.'
  return 'Something went wrong. Please try again.'
}
