// Bazaar Day: the pure parts of the API (schema: migrations 0015-0016; contract: docs/API_CONTRACT.md "Bazaar Days").
// Input checks, response shapes and the mapping from the database's VBX_* refusals to API errors. No database here, so
// the unit tests import this file directly.
//
// The database is the source of truth for every rule that involves other rows or the clock (status flow, quota, claim
// deadline, start time, shop ownership and approval). The checks below only catch malformed input early, with field
// messages; they never replace a database rule.
import { ApiError, invalid, type ErrorDetail } from './http'
import { contractError, type ContractErrors } from './database-errors'

/** Bazaar Days are shown and grouped in this zone ("ET"). The `month` query means a month in this zone. */
export const BAZAAR_TIME_ZONE = 'America/New_York'
/** The same limits as the Marketplace Admin form (apps/web/src/lib/bazaarDayAdminRules.ts); the database allows more. */
export const LIMITS = { name: 80, theme: 60, description: 1000, slugMin: 3, slugMax: 60, capacityMax: 500 } as const
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

export type BazaarStatus = 'draft' | 'published' | 'cancelled'
export type BoothStatus = 'claimed' | 'withdrawn'

export interface BazaarRow {
  id: string; slug: string; name: string; theme: string
  starts_at: string | Date; ends_at: string | Date; time_zone: string
  capacity: number; claim_closes_at: string | Date; status: BazaarStatus
  created_by: string; created_at: string | Date; updated_at: string | Date
  claimed_count: number
  /** 0020; '' and null when the column is missing (before 0020 is applied). */
  description?: string | null
  cancel_reason?: string | null
}
export interface BoothRow {
  event_id: string; shop_id: string; status: BoothStatus; claimed_at: string | Date
  /** From the booth history; only staff can read it (RLS), so it is null for sellers. */
  withdrawn_at: string | Date | null
}
export interface PublicShop { shop_name: string; shop_slug: string; city: string; state: string; logo: string }

/** What the API writes to bazaar_events (the columns vb_app may insert or update). */
export interface BazaarInput {
  slug: string; name: string; theme: string; starts_at: string; ends_at: string
  time_zone: string; capacity: number; claim_closes_at: string
  /** 0020. '' means none. */
  description: string
}

const iso = (v: string | Date | null | undefined): string | null => {
  if (v == null) return null
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim())

/** upcoming before the start, live until the end, then ended. Derived from the clock on every read. */
export function phaseOf(row: Pick<BazaarRow, 'starts_at' | 'ends_at'>, now: Date = new Date()) {
  const t = now.getTime(), s = new Date(row.starts_at).getTime(), e = new Date(row.ends_at).getTime()
  return t < s ? 'upcoming' : t < e ? 'live' : 'ended'
}

/** GET /api/bazaar-days, /next and /:idOrSlug. Public fields only: never created_by. */
export function publicBazaarDay(row: BazaarRow, now: Date = new Date()) {
  return {
    id: row.id, slug: row.slug, name: row.name, theme: row.theme || null,
    startsAt: iso(row.starts_at)!, endsAt: iso(row.ends_at)!, timeZone: row.time_zone,
    status: row.status, phase: phaseOf(row, now),
    capacity: Number(row.capacity), claimedCount: Number(row.claimed_count ?? 0),
    claimClosesAt: iso(row.claim_closes_at),
    description: row.description || '',
  }
}

/**
 * Marketplace Admin view: the public fields plus `cancelReason` (0020; staff-facing only) and `createdBy`. Days cancelled
 * before 0020, or by an API without it, have `cancelReason: null`; their reason is in the audit log.
 */
export function adminBazaarDay(row: BazaarRow, now: Date = new Date()) {
  return { ...publicBazaarDay(row, now), cancelReason: row.cancel_reason || null, createdBy: row.created_by }
}

export const bazaarSummary = (row: BazaarRow, now: Date = new Date()) => {
  const d = publicBazaarDay(row, now)
  return { id: d.id, slug: d.slug, name: d.name, startsAt: d.startsAt, endsAt: d.endsAt, timeZone: d.timeZone, phase: d.phase, status: d.status }
}

/**
 * A booth has no id of its own: the database key is (event, shop). The API uses the shop id as the booth id, which is
 * unique within one Bazaar Day (every booth route is scoped to a Bazaar Day).
 */
export function myBooth(booth: BoothRow, day: BazaarRow, now: Date = new Date()) {
  return {
    id: booth.shop_id, bazaarDayId: booth.event_id, status: booth.status,
    claimedAt: iso(booth.claimed_at)!, withdrawnAt: booth.status === 'withdrawn' ? iso(booth.withdrawn_at) : null,
    bazaarDay: bazaarSummary(day, now),
  }
}

export const publicBooth = (s: PublicShop) => ({ shopName: s.shop_name, shopSlug: s.shop_slug, city: s.city, state: s.state, logo: s.logo || null })

/** Admin booth list: public shop info only (never the owner's email or address). */
export function adminBooth(booth: BoothRow & PublicShop) {
  return {
    id: booth.shop_id, bazaarDayId: booth.event_id, shopId: booth.shop_id,
    shopName: booth.shop_name, shopSlug: booth.shop_slug, city: booth.city, state: booth.state,
    status: booth.status, claimedAt: iso(booth.claimed_at)!,
    withdrawnAt: booth.status === 'withdrawn' ? iso(booth.withdrawn_at) : null,
    removedReason: null,
  }
}

/** `?month=YYYY-MM` as the [start, end) instants of that month in ET. Defaults to the current ET month. */
export function monthRange(value: string | null, now: Date = new Date()): { month: string; from: Date; to: Date } {
  const month = value ?? etMonth(now)
  const m = MONTH.exec(month)
  if (!m) invalid([{ field: 'month', message: 'Use the form YYYY-MM' }])
  const y = Number(m![1]), mo = Number(m![2])
  return { month, from: etMidnight(y, mo, 1), to: etMidnight(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, 1) }
}

const etParts = (at: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: BAZAAR_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
}).formatToParts(at).map((p) => [p.type, Number(p.value)]))
const etMonth = (at: Date) => { const p = etParts(at); return `${p.year}-${String(p.month).padStart(2, '0')}` }
/** The UTC instant of 00:00 ET on a date (handles EST and EDT). */
function etMidnight(y: number, mo: number, d: number): Date {
  const wanted = Date.UTC(y, mo - 1, d)
  let guess = wanted
  for (let i = 0; i < 3; i++) { const p = etParts(new Date(guess)); guess += wanted - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) }
  return new Date(guess)
}

const isoInput = (v: unknown): string | null => {
  const s = text(v)
  if (!s || !/^\d{4}-\d{2}-\d{2}T/.test(s)) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * Body of POST /api/admin/bazaar-days and PUT /api/admin/bazaar-days/:id (the web's BazaarDayInput). A missing claim
 * deadline means "until the Bazaar Day starts" (the column is required). `description` is optional plain text (0020).
 */
export function bazaarInput(body: any): BazaarInput {
  const details: ErrorDetail[] = []
  const add = (field: string, message: string) => details.push({ field, message })
  const name = text(body?.name), slug = text(body?.slug), theme = text(body?.theme), description = text(body?.description).replace(/\r\n?/g, '\n')
  const timeZone = text(body?.timeZone) || BAZAAR_TIME_ZONE
  const startsAt = isoInput(body?.startsAt), endsAt = isoInput(body?.endsAt)
  const claimRaw = body?.claimClosesAt
  const claimClosesAt = claimRaw == null || text(claimRaw) === '' ? startsAt : isoInput(claimRaw)
  const capacity = typeof body?.capacity === 'number' ? body.capacity : /^\d+$/.test(text(body?.capacity)) ? Number(text(body?.capacity)) : NaN

  if (name.length < 2 || name.length > LIMITS.name) add('name', `Use 2 to ${LIMITS.name} characters`)
  if (!SLUG.test(slug)) add('slug', 'Use lowercase letters, numbers and single hyphens')
  else if (slug.length < LIMITS.slugMin || slug.length > LIMITS.slugMax) add('slug', `Use ${LIMITS.slugMin} to ${LIMITS.slugMax} characters`)
  if (theme.length > LIMITS.theme) add('theme', `Use at most ${LIMITS.theme} characters`)
  if (description.length > LIMITS.description) add('description', `Use at most ${LIMITS.description} characters`)
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(timeZone) || timeZone.length > 64) add('timeZone', 'Use an IANA time zone name')
  if (!startsAt) add('startsAt', 'Enter a valid date and time')
  if (!endsAt) add('endsAt', 'Enter a valid date and time')
  else if (startsAt && endsAt <= startsAt) add('endsAt', 'The end must be after the start')
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > LIMITS.capacityMax) add('capacity', `Enter a whole number from 1 to ${LIMITS.capacityMax}`)
  if (!claimClosesAt) add('claimClosesAt', 'Enter a valid date and time, or leave it empty')
  else if (startsAt && claimClosesAt > startsAt) add('claimClosesAt', 'The claim deadline must be before the start')
  if (details.length) invalid(details)
  return { slug, name, theme, starts_at: startsAt!, ends_at: endsAt!, time_zone: timeZone, capacity, claim_closes_at: claimClosesAt!, description }
}

/** PATCH /api/admin/bazaar-days/:id: `{ status: 'published' }` or `{ status: 'cancelled', reason }`. */
export function statusChange(body: any): { status: 'published' | 'cancelled'; reason: string } {
  const status = text(body?.status), reason = text(body?.reason).slice(0, 500)
  if (status !== 'published' && status !== 'cancelled') invalid([{ field: 'status', message: 'Use published or cancelled' }])
  if (status === 'cancelled' && !reason) invalid([{ field: 'reason', message: 'Enter a reason' }])
  return { status: status as 'published' | 'cancelled', reason }
}

/**
 * The database's refusals (0015-0016) as API errors. Claim and withdraw codes are the ones agreed with the web on
 * 2026-12-08 (apps/web/src/lib/bazaarDayRules.ts BAZAAR_ERROR_MESSAGES). A missing or wrong actor is a server bug,
 * never the caller's fault: it is left unmapped so it is logged and answered 500.
 */
export const BAZAAR_DB_ERRORS: ContractErrors = {
  '23514:VBX_CAPACITY_REACHED': { status: 409, code: 'BAZAAR_FULL', message: 'Every booth has been claimed.' },
  '23505:VBX_ALREADY_CLAIMED': { status: 409, code: 'BOOTH_ALREADY_CLAIMED', message: 'Your shop already has a booth at this Bazaar Day.' },
  '23514:VBX_CLAIM_CLOSED': { status: 409, code: 'CLAIMING_CLOSED', message: 'The claim deadline has passed.' },
  '23514:VBX_EVENT_STARTED': { status: 409, code: 'BAZAAR_STARTED', message: 'This Bazaar Day has already started.' },
  '23514:VBX_EVENT_NOT_PUBLISHED': { status: 409, code: 'BAZAAR_NOT_PUBLISHED', message: 'This Bazaar Day is not open for booths.' },
  '23514:VBX_SHOP_NOT_APPROVED': { status: 403, code: 'SHOP_NOT_APPROVED', message: 'Your shop must be approved before you can claim a booth.' },
  '23514:VBX_NOT_CLAIMED': { status: 404, code: 'NOT_FOUND', message: 'You have no booth at this Bazaar Day.' },
  'P0002:VBX_EVENT_NOT_FOUND': { status: 404, code: 'NOT_FOUND', message: 'Bazaar Day not found' },
  '42501:VBX_NOT_YOURS': { status: 403, code: 'FORBIDDEN', message: 'This is not your shop.' },
  '42501:VBX_ACTOR_NOT_AUTHORIZED': { status: 403, code: 'FORBIDDEN', message: 'This account cannot do that.' },
  '42501:VBX_STAFF_REQUIRED': { status: 403, code: 'FORBIDDEN', message: 'You do not have permission for this action.' },
  // Marketplace Admin edits.
  '23514:VBX_EVENT_NOT_EDITABLE': { status: 409, code: 'CONFLICT', message: 'A cancelled Bazaar Day can’t be changed.' },
  '23514:VBX_INVALID_TRANSITION': { status: 409, code: 'CONFLICT', message: 'This Bazaar Day can’t move to that status.' },
  '23514:VBX_SLUG_LOCKED': { status: 422, code: 'VALIDATION_ERROR', message: 'The web address of a published Bazaar Day can’t change.', field: 'slug' },
  '23514:VBX_INVALID_TIME_ZONE': { status: 422, code: 'VALIDATION_ERROR', message: 'Use an IANA time zone name', field: 'timeZone' },
  '23514:VBX_CAPACITY_BELOW_CLAIMED': { status: 422, code: 'VALIDATION_ERROR', message: 'Capacity can’t be lower than the booths already claimed.', field: 'capacity' },
}

/** Postgres' own refusals (no VBX_ prefix) that still have a precise meaning here. */
const CONSTRAINT_ERRORS: Record<string, { field: string; message: string }> = {
  bazaar_events_slug_key: { field: 'slug', message: 'Another Bazaar Day already uses this web address.' },
}

export function rethrowBazaarError(error: unknown): never {
  if (error instanceof ApiError) throw error
  const constraint = (error as any)?.constraint ?? (error as any)?.constraint_name
  if (typeof constraint === 'string' && CONSTRAINT_ERRORS[constraint]) invalid([CONSTRAINT_ERRORS[constraint]])
  // Bun SQL may not expose the constraint name; the unique slug index is the only other 23505 in these tables.
  if ((error as any)?.errno === '23505' && /bazaar_events_slug_key/.test(String((error as any)?.message))) invalid([CONSTRAINT_ERRORS.bazaar_events_slug_key])
  const mapped = contractError(error, BAZAAR_DB_ERRORS)
  if (!mapped) throw error
  if (mapped.status === 422 && mapped.field) invalid([{ field: mapped.field, message: mapped.message }])
  throw new ApiError(mapped.status, mapped.code, mapped.message)
}
