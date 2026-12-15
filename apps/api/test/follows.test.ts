// Follow a maker and Bazaar Day reminders (migration 0018): the reminder windows, the reminder email, the calendar file,
// and the routes (routes/follows.ts) against an in-memory store.
import { describe, expect, test } from 'bun:test'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { bazaarDayIcs, reminderDue, reminderMail, whenLabel } from '../src/lib/follows'
import { followRoutes, type FollowDeps } from '../src/routes/follows'
import type { DayRow, FollowStore } from '../src/lib/follow-store'

const H = 3_600_000, M = 60_000
// Saturday 2026-12-19, 10 AM ET (15:00 UTC).
const START = new Date('2026-12-19T15:00:00Z')
const published = { startsAt: START, status: 'published' }
const at = (lead: number) => new Date(START.getTime() - lead)
const fresh = (createdLead: number) => ({ createdAt: at(createdLead), dayBeforeSentAt: null, startingSentAt: null })

describe('reminderDue', () => {
  test('day before: from 24 h until 2 h before, for reminders set at least 24 h ahead', () => {
    expect(reminderDue(fresh(48 * H), published, at(25 * H))).toBeNull()
    expect(reminderDue(fresh(48 * H), published, at(24 * H))).toBe('day_before')
    expect(reminderDue(fresh(48 * H), published, at(3 * H))).toBe('day_before')
    expect(reminderDue(fresh(48 * H), published, at(2 * H))).toBeNull()
  })
  test('a reminder set the evening before gets the starting email only', () => {
    expect(reminderDue(fresh(12 * H), published, at(10 * H))).toBeNull()
    expect(reminderDue(fresh(12 * H), published, at(10 * M))).toBe('starting')
  })
  test('starting: from 15 min before until 30 min after the start', () => {
    expect(reminderDue(fresh(48 * H), published, at(16 * M))).toBeNull()
    expect(reminderDue(fresh(48 * H), published, at(15 * M))).toBe('starting')
    expect(reminderDue(fresh(48 * H), published, at(-29 * M))).toBe('starting')
    expect(reminderDue(fresh(48 * H), published, at(-30 * M))).toBeNull()
  })
  test('nothing is sent twice, and nothing for a cancelled day', () => {
    expect(reminderDue({ ...fresh(48 * H), dayBeforeSentAt: at(20 * H) }, published, at(10 * H))).toBeNull()
    expect(reminderDue({ ...fresh(48 * H), startingSentAt: at(10 * M) }, published, at(5 * M))).toBeNull()
    expect(reminderDue(fresh(48 * H), { ...published, status: 'cancelled' }, at(10 * M))).toBeNull()
  })
})

describe('reminder email', () => {
  test('time in the Bazaar Day time zone, short zone names', () => {
    expect(whenLabel(START, 'America/New_York')).toBe('Saturday, December 19 at 10 AM ET')
    expect(whenLabel(new Date('2026-12-19T15:30:00Z'), 'America/Los_Angeles')).toBe('Saturday, December 19 at 7:30 AM PT')
  })
  test('escapes names and links followed makers', () => {
    const [subject, body] = reminderMail({ kind: 'day_before', webUrl: 'https://voxbooths.com', day: { slug: 'winter-market', name: 'Winter <Market>', startsAt: START, timeZone: 'America/New_York' },
      followedBooths: [{ name: 'Clay & Co', slug: 'clay-co' }] })
    expect(subject).toBe('Winter <Market> is tomorrow')
    expect(body).toContain('<b>Winter &lt;Market&gt;</b> starts Saturday, December 19 at 10 AM ET.')
    expect(body).toContain('<a href="https://voxbooths.com/shop/clay-co">Clay &amp; Co</a>')
    expect(body).toContain('href="https://voxbooths.com/bazaar-days/winter-market"')
    expect(body).toContain('href="https://voxbooths.com/account/following"')
    expect(body).not.toContain('<Market>')
  })
  test('starting email without followed makers', () => {
    const [subject, body] = reminderMail({ kind: 'starting', webUrl: 'https://voxbooths.com', day: { slug: 'w', name: 'Winter Market', startsAt: START, timeZone: 'America/New_York' }, followedBooths: [] })
    expect(subject).toBe('Winter Market is starting now')
    expect(body).not.toContain('Makers you follow')
    expect(body).toContain('Walk the booths')
  })
})

describe('calendar file', () => {
  const day = { id: 'bzd_abc12345', slug: 'winter-market', name: 'Winter Market, Holiday; Edition', theme: 'Gifts made by hand', startsAt: START, endsAt: new Date('2026-12-19T23:00:00Z'), status: 'published' }
  test('a valid VEVENT with UTC times, escaped text and a 15-minute alarm', () => {
    const ics = bazaarDayIcs(day, 'https://voxbooths.com', new Date('2026-12-10T12:00:00Z'))
    const lines = ics.split('\r\n')
    expect(lines[0]).toBe('BEGIN:VCALENDAR')
    expect(lines).toContain('DTSTART:20261219T150000Z')
    expect(lines).toContain('DTEND:20261219T230000Z')
    expect(lines).toContain('DTSTAMP:20261210T120000Z')
    expect(lines).toContain('UID:bzd_abc12345@voxbooths.com')
    expect(lines).toContain('TRIGGER:-PT15M')
    expect(ics).toContain('SUMMARY:Winter Market\\, Holiday\\; Edition · VoxBooths Bazaar Day')
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true)
    for (const line of lines) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75)
  })
  test('a cancelled day is marked cancelled', () => expect(bazaarDayIcs({ ...day, status: 'cancelled' }, 'https://voxbooths.com')).toContain('STATUS:CANCELLED'))
})

// ---------------- Routes ----------------

const NOW = new Date('2026-12-10T12:00:00Z')
const missingTable = () => Object.assign(new Error('relation "voxbazaar.shop_follows" does not exist'), { errno: '42P01' })

function fakeStore(opts: { missing?: boolean } = {}) {
  const shops = [{ id: 'shp_a', slug: 'blue-ridge-clayworks', name: 'Blue Ridge Clayworks', status: 'approved' }, { id: 'shp_p', slug: 'pending-shop', name: 'Pending', status: 'pending' }]
  const days: DayRow[] = [
    { id: 'bzd_win00001', slug: 'winter-market', name: 'Winter Market', theme: '', starts_at: START, ends_at: new Date(START.getTime() + 8 * H), time_zone: 'America/New_York', status: 'published' },
    { id: 'bzd_old00001', slug: 'fall-market', name: 'Fall Market', theme: '', starts_at: new Date('2026-11-01T15:00:00Z'), ends_at: new Date('2026-11-01T23:00:00Z'), time_zone: 'America/New_York', status: 'published' },
    { id: 'bzd_cxl00001', slug: 'cancelled-market', name: 'Cancelled', theme: '', starts_at: START, ends_at: new Date(START.getTime() + 8 * H), time_zone: 'America/New_York', status: 'cancelled' },
  ]
  const follows = new Set<string>(), reminders = new Set<string>()
  const guard = () => { if (opts.missing) throw missingTable() }
  const store: FollowStore = {
    async shop(slug) { const s = shops.find((x) => x.slug === slug && x.status === 'approved'); return s ? { id: s.id, slug: s.slug, name: s.name } : null },
    async followState(userId, shopId) { guard(); return { following: !!userId && follows.has(`${userId}|${shopId}`), followers: [...follows].filter((f) => f.endsWith('|' + shopId)).length } },
    async follow(userId, shopId) { guard(); follows.add(`${userId}|${shopId}`) },
    async unfollow(userId, shopId) { guard(); follows.delete(`${userId}|${shopId}`) },
    async following(userId) {
      guard()
      return [...follows].filter((f) => f.startsWith(userId + '|')).map((f) => {
        const s = shops.find((x) => x.id === f.split('|')[1])!
        return { shop: { id: s.id, slug: s.slug, name: s.name } as any, store_hours: { timeZone: 'America/New_York', weekly: [{ day: 4, opens: '06:00', closes: '08:00' }] }, followed_at: NOW,
          next_day: { slug: 'winter-market', name: 'Winter Market', starts_at: START } }
      })
    },
    async day(key) { return days.find((d) => d.id === key || d.slug === key) ?? null },
    async reminded(userId, eventId) { guard(); return reminders.has(`${userId}|${eventId}`) },
    async remind(userId, eventId) { guard(); reminders.add(`${userId}|${eventId}`) },
    async unremind(userId, eventId) { guard(); reminders.delete(`${userId}|${eventId}`) },
    async reminders(userId, now) { guard(); return days.filter((d) => reminders.has(`${userId}|${d.id}`) && d.ends_at > now) },
  }
  return { store, follows, reminders }
}

function setup(opts: { missing?: boolean } = {}) {
  const fake = fakeStore(opts)
  const r = new Router()
  const user = (ctx: Ctx) => ctx.req.headers.get('x-test-user')
  const deps: FollowDeps = {
    store: fake.store, now: () => NOW, webUrl: 'https://voxbooths.com',
    async currentUser(ctx) { const id = user(ctx); return id ? { id } : null },
    async requireUser(ctx) { const id = user(ctx); if (!id) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'); return { id } },
  }
  followRoutes(r, deps)
  async function call(method: string, path: string, u?: string) {
    const url = new URL('http://api.test' + path)
    const m = r.match(method, url.pathname)
    if (!m || m === 'method') return { status: 404, body: null as any, raw: null as Response | null }
    const ctx = { req: new Request(url, { method, headers: u ? { 'x-test-user': u } : {} }), url, params: m.params, query: url.searchParams, body: {}, ip: '127.0.0.1', cookies: {}, setCookie: [] } as Ctx
    try {
      const out: any = await m.handler(ctx)
      if (out instanceof Response) return { status: out.status, body: null, raw: out }
      return { status: 200, body: out?.__envelope ? { data: out.data, meta: out.meta } : { data: out }, raw: null }
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, body: { error: { code: e.code } }, raw: null }
      throw e
    }
  }
  return { ...fake, call }
}

describe('follow routes', () => {
  test('anyone reads the count; following needs a signed-in member', async () => {
    const { call } = setup()
    expect((await call('GET', '/api/shops/blue-ridge-clayworks/follow')).body).toEqual({ data: { following: false, followers: 0 } })
    expect((await call('PUT', '/api/shops/blue-ridge-clayworks/follow')).status).toBe(401)
    expect((await call('PUT', '/api/shops/blue-ridge-clayworks/follow', 'usr_a')).body).toEqual({ data: { following: true, followers: 1 } })
    expect((await call('PUT', '/api/shops/blue-ridge-clayworks/follow', 'usr_a')).body).toEqual({ data: { following: true, followers: 1 } })
    expect((await call('GET', '/api/shops/blue-ridge-clayworks/follow', 'usr_b')).body).toEqual({ data: { following: false, followers: 1 } })
    expect((await call('DELETE', '/api/shops/blue-ridge-clayworks/follow', 'usr_a')).body).toEqual({ data: { following: false, followers: 0 } })
  })
  test('only approved shops can be followed', async () => {
    const { call } = setup()
    expect((await call('PUT', '/api/shops/pending-shop/follow', 'usr_a')).status).toBe(404)
    expect((await call('GET', '/api/shops/nope/follow')).status).toBe(404)
  })
  test('the member sees only their own followed shops, with store hours and the next Bazaar Day', async () => {
    const { call } = setup()
    await call('PUT', '/api/shops/blue-ridge-clayworks/follow', 'usr_a')
    expect((await call('GET', '/api/me/following')).status).toBe(401)
    expect((await call('GET', '/api/me/following', 'usr_b')).body.data).toEqual([])
    const res = await call('GET', '/api/me/following', 'usr_a')
    expect(res.body.meta).toEqual({ total: 1 })
    // Thursday 2026-12-10 7 AM ET: inside the 6-8 AM window.
    expect(res.body.data[0]).toEqual({ shop: { id: 'shp_a', slug: 'blue-ridge-clayworks', name: 'Blue Ridge Clayworks' }, followedAt: NOW.toISOString(),
      openNow: true, hoursToday: '6 AM – 8 AM ET', opensNext: null, closedToday: null, nextClosure: null, nextBazaarDay: { slug: 'winter-market', name: 'Winter Market', startsAt: START.toISOString() } })
  })
})

describe('reminder routes', () => {
  test('remind, read, list and cancel', async () => {
    const { call } = setup()
    expect((await call('PUT', '/api/bazaar-days/winter-market/reminder')).status).toBe(401)
    expect((await call('GET', '/api/bazaar-days/winter-market/reminder', 'usr_a')).body).toEqual({ data: { reminded: false } })
    expect((await call('PUT', '/api/bazaar-days/winter-market/reminder', 'usr_a')).body).toEqual({ data: { reminded: true } })
    expect((await call('GET', '/api/bazaar-days/bzd_win00001/reminder', 'usr_a')).body).toEqual({ data: { reminded: true } })
    const list = await call('GET', '/api/me/reminders', 'usr_a')
    expect(list.body.data.map((d: any) => [d.slug, d.phase])).toEqual([['winter-market', 'upcoming']])
    expect(Object.keys(list.body.data[0]).sort()).toEqual(['endsAt', 'id', 'name', 'phase', 'slug', 'startsAt', 'status', 'theme', 'timeZone'])
    expect((await call('GET', '/api/me/reminders', 'usr_b')).body.data).toEqual([])
    expect((await call('DELETE', '/api/bazaar-days/winter-market/reminder', 'usr_a')).body).toEqual({ data: { reminded: false } })
  })
  test('no new reminder for a cancelled or started Bazaar Day; unknown days are 404', async () => {
    const { call } = setup()
    expect((await call('PUT', '/api/bazaar-days/cancelled-market/reminder', 'usr_a')).body.error.code).toBe('BAZAAR_DAY_CANCELLED')
    expect((await call('PUT', '/api/bazaar-days/fall-market/reminder', 'usr_a')).body.error.code).toBe('BAZAAR_DAY_STARTED')
    expect((await call('PUT', '/api/bazaar-days/nope/reminder', 'usr_a')).status).toBe(404)
  })
  test('the calendar file is public', async () => {
    const { call } = setup()
    const res = await call('GET', '/api/bazaar-days/winter-market/calendar.ics')
    expect(res.status).toBe(200)
    expect(res.raw!.headers.get('content-type')).toBe('text/calendar; charset=utf-8')
    expect(res.raw!.headers.get('content-disposition')).toBe('attachment; filename="winter-market.ics"')
    expect(await res.raw!.text()).toContain('SUMMARY:Winter Market · VoxBooths Bazaar Day')
  })
})

describe('before migration 0018 is applied', () => {
  test('reads answer as if nothing is followed; writes answer 503', async () => {
    const { call } = setup({ missing: true })
    expect((await call('GET', '/api/shops/blue-ridge-clayworks/follow', 'usr_a')).body).toEqual({ data: { following: false, followers: 0 } })
    expect((await call('GET', '/api/me/following', 'usr_a')).body.data).toEqual([])
    expect((await call('GET', '/api/me/reminders', 'usr_a')).body.data).toEqual([])
    expect((await call('PUT', '/api/shops/blue-ridge-clayworks/follow', 'usr_a')).body.error.code).toBe('FEATURE_UNAVAILABLE')
    expect((await call('PUT', '/api/bazaar-days/winter-market/reminder', 'usr_a')).body.error.code).toBe('FEATURE_UNAVAILABLE')
  })
})

describe('reminder loop', () => {
  test('a failing run is logged once per outage, not every minute', async () => {
    const { startReminderLoop } = await import('../src/lib/reminder-sender')
    const lines: any[] = []
    const broken = (() => Promise.reject(missingTable())) as any
    const stop = startReminderLoop(broken, { webUrl: 'https://voxbooths.com', send: async () => {}, intervalMs: 5, log: (l) => lines.push(l) })
    await new Promise((r) => setTimeout(r, 60))
    stop()
    expect(lines).toEqual([{ event: 'bazaar_reminders_run_failed' }])
  })
})
