// TEST FIXTURE ONLY: Bazaar Day routes in the response shapes of apps/api/src/routes/bazaar-days.ts (migrations
// 0015-0016, 0020). It follows the API's known gaps on purpose, so the browser tests see what production will return:
// a booth's id is its shop id, removedReason is always null, and staff can't remove a booth (409 NOT_SUPPORTED).
// description is public; cancelReason is on admin routes only (null for the seeded day cancelled "before 0020").
// Seed: Saturdays 10 am – 4 pm ET in this month and next; next month's 3rd Saturday is full and its 4th is cancelled.

const TZ = 'America/New_York'
const THEMES = ['Ceramics & clay', 'Woodwork', 'Textiles & fiber', 'Holiday gifts', 'Glass & metal']
const OTHER_SHOPS = [
  ['Green Mountain Woodshop', 'Burlington', 'VT'], ['Shenandoah Basket Co.', 'Harrisonburg', 'VA'], ['Indigo & Oak Dye Studio', 'Richmond', 'VA'],
  ['Potomac Glassworks', 'Alexandria', 'VA'], ['Steel City Metalworks', 'Pittsburgh', 'PA'], ['Lone Star Leather', 'Austin', 'TX'],
  ['Harbor Light Candles', 'Portland', 'ME'], ['Prairie Loom', 'Lawrence', 'KS'], ['Desert Bloom Ceramics', 'Tucson', 'AZ'],
]
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const ok = (data) => [200, { data, meta: {} }]
const fail = (status, code, message, details) => [status, { error: { code, message, ...(details ? { details } : {}) } }]
const invalid = (details) => fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', details)
const pad = (n) => String(n).padStart(2, '0')

const etParts = (at) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
  .formatToParts(at).map((p) => [p.type, Number(p.value)]))
const monthKey = (at = new Date()) => { const p = etParts(at); return `${p.year}-${pad(p.month)}` }
const addMonths = (key, n) => { const [y, m] = key.split('-').map(Number), t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}` }
/** The UTC instant of a wall-clock time in ET (handles EST and EDT). */
function etTime(date, time) {
  const [y, mo, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number), wanted = Date.UTC(y, mo - 1, d, h, mi)
  let guess = wanted
  for (let i = 0; i < 3; i++) { const p = etParts(new Date(guess)); guess += wanted - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) }
  return new Date(guess)
}
const phaseOf = (d, now = Date.now()) => (now < Date.parse(d.startsAt) ? 'upcoming' : now < Date.parse(d.endsAt) ? 'live' : 'ended')

let state = null
export function resetBazaarDays() {
  const days = [], booths = []
  const first = monthKey()
  for (const [mi, key] of [first, addMonths(first, 1)].entries()) {
    const [y, m] = key.split('-').map(Number), sats = []
    for (let d = 1; d <= new Date(Date.UTC(y, m, 0)).getUTCDate(); d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 6) sats.push(d)
    sats.slice(0, 4).forEach((d, i) => {
      const date = `${key}-${pad(d)}`, start = etTime(date, '10:00'), end = etTime(date, '16:00')
      const full = mi === 1 && i === 2, cancelled = mi === 1 && i === 3, capacity = 24, id = `bzd_${date}`
      days.push({ id, slug: `bazaar-day-${date}`, name: `${new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15)))} Bazaar Day ${i + 1}`,
        theme: THEMES[(m + i) % THEMES.length], startsAt: start.toISOString(), endsAt: end.toISOString(), timeZone: TZ, status: cancelled ? 'cancelled' : 'published',
        capacity, claimClosesAt: new Date(start.getTime() - 2 * 86400_000).toISOString(), createdBy: 'usr_fx_super',
        description: i === 0 ? 'Meet the makers in person: demos all day, gift wrapping at every booth.\nFree entry.' : '', cancelReason: null })
      const claimed = full ? capacity : 6 + ((d * 5) % 13)
      for (let b = 0; b < claimed; b++) {
        const [shopName, city, st] = OTHER_SHOPS[b % OTHER_SHOPS.length], n = Math.floor(b / OTHER_SHOPS.length)
        booths.push({ eventId: id, shopId: `shp_mock_${b}`, shopName: n ? `${shopName} ${n + 1}` : shopName, shopSlug: `mock-shop-${b}`, city, state: st,
          status: 'claimed', claimedAt: new Date(start.getTime() - (20 - (b % 10)) * 86400_000).toISOString(), withdrawnAt: null })
      }
    })
  }
  state = { days, booths, seq: 0 }
}

const claimedCount = (id) => state.booths.filter((b) => b.eventId === id && b.status === 'claimed').length
const publicDay = (d) => ({ id: d.id, slug: d.slug, name: d.name, theme: d.theme || null, startsAt: d.startsAt, endsAt: d.endsAt, timeZone: d.timeZone,
  status: d.status, phase: phaseOf(d), capacity: d.capacity, claimedCount: claimedCount(d.id), claimClosesAt: d.claimClosesAt, description: d.description || '' })
const adminDay = (d) => ({ ...publicDay(d), cancelReason: d.cancelReason || null, createdBy: d.createdBy })
const summary = (d) => { const v = publicDay(d); return { id: v.id, slug: v.slug, name: v.name, startsAt: v.startsAt, endsAt: v.endsAt, timeZone: v.timeZone, phase: v.phase, status: v.status } }
const myBooth = (b) => ({ id: b.shopId, bazaarDayId: b.eventId, status: b.status, claimedAt: b.claimedAt, withdrawnAt: null, bazaarDay: summary(state.days.find((d) => d.id === b.eventId)) })
const adminBooth = (b) => ({ id: b.shopId, bazaarDayId: b.eventId, shopId: b.shopId, shopName: b.shopName, shopSlug: b.shopSlug, city: b.city, state: b.state,
  status: b.status, claimedAt: b.claimedAt, withdrawnAt: b.status === 'withdrawn' ? b.withdrawnAt : null, removedReason: null })
const inMonth = (d, key) => monthKey(new Date(d.startsAt)) === key
const byStart = (a, b) => a.startsAt.localeCompare(b.startsAt)

function input(body, existing) {
  const details = [], add = (field, message) => details.push({ field, message })
  const t = (v) => (typeof v === 'string' ? v.trim() : '')
  const name = t(body.name), slug = t(body.slug), theme = t(body.theme), description = t(body.description).replace(/\r\n?/g, '\n'), startsAt = t(body.startsAt), endsAt = t(body.endsAt)
  const claimClosesAt = t(body.claimClosesAt) || startsAt, capacity = body.capacity
  if (name.length < 2 || name.length > 80) add('name', 'Use 2 to 80 characters')
  if (description.length > 1000) add('description', 'Use at most 1000 characters')
  if (!SLUG.test(slug) || slug.length < 3 || slug.length > 60) add('slug', 'Use lowercase letters, numbers and single hyphens')
  else if (state.days.some((d) => d.slug === slug && d.id !== existing?.id)) add('slug', 'Another Bazaar Day already uses this web address')
  if (existing && existing.status !== 'draft' && slug !== existing.slug) add('slug', 'The web address of a published Bazaar Day can’t change.')
  if (Number.isNaN(Date.parse(startsAt))) add('startsAt', 'Enter a valid date and time')
  if (Number.isNaN(Date.parse(endsAt))) add('endsAt', 'Enter a valid date and time')
  else if (Date.parse(endsAt) <= Date.parse(startsAt)) add('endsAt', 'The end must be after the start')
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) add('capacity', 'Enter a whole number from 1 to 500')
  else if (existing && capacity < claimedCount(existing.id)) add('capacity', 'Capacity can’t be lower than the booths already claimed.')
  if (Date.parse(claimClosesAt) > Date.parse(startsAt)) add('claimClosesAt', 'The claim deadline must be before the start')
  return details.length ? { error: invalid(details) } : { value: { name, slug, theme, description, startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString(), timeZone: TZ, capacity, claimClosesAt: new Date(claimClosesAt).toISOString() } }
}

/**
 * Returns [status, body] for a Bazaar Day route, or null for any other path.
 * `user` is the signed-in fixture user (or null); `shopApproved()` says whether the seller's shop may claim.
 */
export function handleBazaarDays(method, url, raw, user, shopApproved) {
  const p = url.pathname
  if (!p.startsWith('/api/bazaar-days') && !p.startsWith('/api/admin/bazaar-days') && p !== '/api/me/bazaar-booths') return null
  if (!state) resetBazaarDays()
  const body = raw ? JSON.parse(raw) : {}
  const find = (idOrSlug) => state.days.find((d) => d.id === idOrSlug || d.slug === idOrSlug)
  const notFound = () => fail(404, 'NOT_FOUND', 'Bazaar Day not found')
  let m

  // ---- Public and seller ----
  if (method === 'GET' && p === '/api/bazaar-days') {
    const month = url.searchParams.get('month') || monthKey()
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return invalid([{ field: 'month', message: 'Use the form YYYY-MM' }])
    return ok(state.days.filter((d) => d.status !== 'draft' && inMonth(d, month)).sort(byStart).map(publicDay))
  }
  if (method === 'GET' && p === '/api/bazaar-days/next') {
    const d = state.days.filter((x) => x.status === 'published' && phaseOf(x) !== 'ended').sort(byStart)[0]
    return d ? ok(publicDay(d)) : fail(404, 'NOT_FOUND', 'No upcoming Bazaar Day')
  }
  if (method === 'GET' && (m = p.match(/^\/api\/bazaar-days\/([^/]+)$/))) {
    const d = find(decodeURIComponent(m[1]))
    if (!d || d.status === 'draft') return notFound()
    return ok({ ...publicDay(d), booths: state.booths.filter((b) => b.eventId === d.id && b.status === 'claimed').map(({ shopName, shopSlug, city, state: st }) => ({ shopName, shopSlug, city, state: st, logo: null })) })
  }
  const seller = () => (!user ? fail(401, 'UNAUTHENTICATED', 'Please sign in to continue.') : !user.shopId ? fail(403, 'FORBIDDEN', 'Open your shop first') : null)
  if (method === 'GET' && p === '/api/me/bazaar-booths') {
    const e = seller(); if (e) return e
    return ok(state.booths.filter((b) => b.shopId === user.shopId).map(myBooth))
  }
  if ((m = p.match(/^\/api\/bazaar-days\/([^/]+)\/booths(\/mine)?$/)) && (method === 'POST' && !m[2] || method === 'DELETE' && m[2])) {
    const e = seller(); if (e) return e
    const d = state.days.find((x) => x.id === decodeURIComponent(m[1])); if (!d) return notFound()
    const mine = state.booths.find((b) => b.eventId === d.id && b.shopId === user.shopId), now = Date.now()
    if (method === 'DELETE') {
      if (!mine || mine.status !== 'claimed') return fail(404, 'NOT_FOUND', 'You have no booth at this Bazaar Day.')
      if (now >= Date.parse(d.startsAt)) return fail(409, 'BAZAAR_STARTED', 'This Bazaar Day has already started.')
      Object.assign(mine, { status: 'withdrawn', withdrawnAt: new Date(now).toISOString() })
      return ok(myBooth(mine))
    }
    if (!shopApproved()) return fail(403, 'SHOP_NOT_APPROVED', 'Your shop must be approved before you can claim a booth.')
    if (d.status !== 'published') return fail(409, 'BAZAAR_NOT_PUBLISHED', 'This Bazaar Day is not open for booths.')
    if (now >= Date.parse(d.startsAt)) return fail(409, 'BAZAAR_STARTED', 'This Bazaar Day has already started.')
    if (now >= Date.parse(d.claimClosesAt)) return fail(409, 'CLAIMING_CLOSED', 'The claim deadline has passed.')
    if (mine?.status === 'claimed') return fail(409, 'BOOTH_ALREADY_CLAIMED', 'Your shop already has a booth at this Bazaar Day.')
    if (claimedCount(d.id) >= d.capacity) return fail(409, 'BAZAAR_FULL', 'Every booth has been claimed.')
    const at = new Date(now).toISOString()
    if (mine) Object.assign(mine, { status: 'claimed', claimedAt: at, withdrawnAt: null })
    else state.booths.push({ eventId: d.id, shopId: user.shopId, shopName: 'Blue Ridge Clayworks', shopSlug: 'blue-ridge-clayworks', city: 'Asheville', state: 'NC', status: 'claimed', claimedAt: at, withdrawnAt: null })
    return ok(myBooth(state.booths.find((b) => b.eventId === d.id && b.shopId === user.shopId)))
  }

  // ---- Marketplace Admin (settings:manage: Super Admin in the fixture) ----
  if (p.startsWith('/api/admin/bazaar-days')) {
    if (!user) return fail(401, 'UNAUTHENTICATED', 'Please sign in to continue.')
    if (user.staffRole !== 'super_admin') return fail(403, 'FORBIDDEN', 'You do not have permission for this action.')
    if (method === 'GET' && p === '/api/admin/bazaar-days') {
      const month = url.searchParams.get('month') || monthKey(), status = url.searchParams.get('status')
      return ok(state.days.filter((d) => inMonth(d, month) && (!status || d.status === status)).sort(byStart).map(adminDay))
    }
    if (method === 'POST' && p === '/api/admin/bazaar-days') {
      const r = input(body); if (r.error) return r.error
      const d = { ...r.value, id: 'bzd_new_' + (++state.seq), status: 'draft', createdBy: user.id }
      state.days.push(d)
      return ok(adminDay(d))
    }
    if ((m = p.match(/^\/api\/admin\/bazaar-days\/([^/]+)$/))) {
      const d = state.days.find((x) => x.id === decodeURIComponent(m[1])); if (!d) return notFound()
      if (method === 'GET') return ok(adminDay(d))
      if (method === 'PUT') {
        if (d.status === 'cancelled') return fail(409, 'CONFLICT', 'A cancelled Bazaar Day can’t be changed.')
        const r = input(body, d); if (r.error) return r.error
        Object.assign(d, r.value)
        return ok(adminDay(d))
      }
      if (method === 'PATCH') {
        if (body.status !== 'published' && body.status !== 'cancelled') return invalid([{ field: 'status', message: 'Use published or cancelled' }])
        if (body.status === 'cancelled' && !String(body.reason || '').trim()) return invalid([{ field: 'reason', message: 'Enter a reason' }])
        if (d.status === body.status || d.status === 'cancelled') return fail(409, 'CONFLICT', 'This Bazaar Day can’t move to that status.')
        d.status = body.status
        if (body.status === 'cancelled') d.cancelReason = String(body.reason).trim().slice(0, 500)
        return ok(adminDay(d))
      }
    }
    if (method === 'GET' && (m = p.match(/^\/api\/admin\/bazaar-days\/([^/]+)\/booths$/))) {
      const d = state.days.find((x) => x.id === decodeURIComponent(m[1])); if (!d) return notFound()
      return ok(state.booths.filter((b) => b.eventId === d.id).sort((a, b) => a.claimedAt.localeCompare(b.claimedAt)).map(adminBooth))
    }
    if (method === 'PATCH' && /^\/api\/admin\/bazaar-days\/[^/]+\/booths\/[^/]+$/.test(p)) return fail(409, 'NOT_SUPPORTED', 'Marketplace Admin cannot remove a booth yet. Ask the seller to withdraw it.')
  }
  return fail(method === 'GET' ? 404 : 405, 'NOT_FOUND', `Not available in the test fixture: ${method} ${p}`)
}

/** A published or cancelled Bazaar Day by id or slug, for the follows fixture (reminders). Drafts are hidden. */
export function publicBazaarDay(idOrSlug) {
  if (!state) resetBazaarDays()
  const d = state.days.find((x) => x.id === idOrSlug || x.slug === idOrSlug)
  return d && d.status !== 'draft' ? { ...publicDay(d), phase: phaseOf(d) } : null
}

/**
 * GET /api/shops/:slug `bazaarDays`, like apps/api/src/lib/shop-bazaar-days.ts: published days not yet ended where the
 * shop holds a claimed booth, soonest first, at most 4. Booth pages are cached by the web server for 60 s, so the browser
 * tests read a fixed sample: Green Mountain Woodshop is at the next two published Bazaar Days.
 */
export function shopBazaarDays(shopId, slug) {
  if (!state) resetBazaarDays()
  const sample = slug === 'green-mountain-woodshop'
  return state.days.filter((d) => d.status === 'published' && Date.parse(d.endsAt) > Date.now()
      && (sample || state.booths.some((b) => b.eventId === d.id && b.shopId === shopId && b.status === 'claimed')))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, sample ? 2 : 4)
    .map((d) => ({ id: d.id, slug: d.slug, name: d.name, startsAt: d.startsAt, endsAt: d.endsAt, timeZone: d.timeZone, phase: phaseOf(d), status: d.status }))
}

