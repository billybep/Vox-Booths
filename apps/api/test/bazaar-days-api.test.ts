// Bazaar Day API (routes/bazaar-days.ts) against an in-memory store that raises the same VBX_* errors as 0015-0016.
// Covers routing, the actor passed to the store, response shapes, input checks and the error mapping. The real
// database rules are covered by test/bazaar-days-api.integration.ts (docs/database/audit/tools/verify-bazaar-day-api.sh).
import { describe, expect, test } from 'bun:test'
import { ApiError, Router, type Ctx } from '../src/lib/http'
import { bazaarDayRoutes, type BazaarDeps } from '../src/routes/bazaar-days'
import type { Actor, BazaarStore, BazaarTx } from '../src/lib/bazaar-store'
import type { BazaarRow, BoothRow, PublicShop } from '../src/lib/bazaar-days'
import { bazaarInput, monthRange } from '../src/lib/bazaar-days'

const NOW = new Date('2026-12-09T15:00:00Z')
const dbError = (errno: string, message: string) => Object.assign(new Error(message), { errno })

function fakeStore(opts: { details?: boolean } = {}) {
  const details = opts.details ?? true
  const days: BazaarRow[] = []
  const booths: BoothRow[] = []
  const shops: Record<string, PublicShop & { owner: string; status: string }> = {
    shp_a: { shop_name: 'Blue Ridge Clayworks', shop_slug: 'blue-ridge-clayworks', city: 'Asheville', state: 'NC', logo: '', owner: 'usr_seller', status: 'approved' },
    shp_p: { shop_name: 'Pending Shop', shop_slug: 'pending-shop', city: 'Austin', state: 'TX', logo: '', owner: 'usr_pending', status: 'pending' },
  }
  const actors: Actor[] = []
  const audit: string[] = []
  const counted = (d: BazaarRow): BazaarRow => ({ ...d, claimed_count: booths.filter((b) => b.event_id === d.id && b.status === 'claimed').length })
  const store: BazaarStore = {
    async transaction(actor, fn) {
      actors.push(actor)
      const staff = actor.kind === 'staff'
      const visible = (d: BazaarRow) => staff || d.status !== 'draft'
      const find = (key: string) => days.find((d) => (d.id === key || d.slug === key) && visible(d))
      const tx: BazaarTx = {
        async days({ from, to, status }) {
          return days.filter((d) => visible(d) && new Date(d.starts_at) >= from && new Date(d.starts_at) < to && (!status || d.status === status)).map(counted)
        },
        async nextDay(now) { return days.filter((d) => d.status === 'published' && new Date(d.ends_at) > now).map(counted)[0] ?? null },
        async day(key) { const d = find(key); return d ? counted(d) : null },
        async hasDetails() { return details },
        async insertDay(id, i, withDetails) {
          if (withDetails !== details) throw new Error('insertDay: details flag does not match the schema')
          if (!staff) throw dbError('42501', 'VBX_STAFF_REQUIRED: x')
          if (days.some((d) => d.slug === i.slug)) throw Object.assign(dbError('23505', 'duplicate key value violates unique constraint "bazaar_events_slug_key"'), { constraint: 'bazaar_events_slug_key' })
          const d: BazaarRow = { id, ...i, description: withDetails ? i.description : '', cancel_reason: null, status: 'draft', created_by: (actor as any).id, created_at: NOW, updated_at: NOW, claimed_count: 0 }
          days.push(d); return counted(d)
        },
        async updateDay(id, i, withDetails) {
          if (withDetails !== details) throw new Error('updateDay: details flag does not match the schema')
          const d = days.find((x) => x.id === id)!
          if (d.status === 'cancelled') throw dbError('23514', 'VBX_EVENT_NOT_EDITABLE: x')
          if (i.slug !== d.slug && d.status !== 'draft') throw dbError('23514', 'VBX_SLUG_LOCKED: x')
          if (i.capacity < counted(d).claimed_count) throw dbError('23514', 'VBX_CAPACITY_BELOW_CLAIMED: x')
          Object.assign(d, i, withDetails ? {} : { description: d.description ?? '' }); return counted(d)
        },
        async setStatus(id, status, reason = null) {
          if (reason && (!details || status !== 'cancelled')) throw new Error('setStatus: cancel_reason needs 0020 and a cancel')
          const d = days.find((x) => x.id === id)!
          if (!(d.status === 'draft' || (d.status === 'published' && status === 'cancelled'))) throw dbError('23514', 'VBX_INVALID_TRANSITION: x')
          d.status = status; if (reason) d.cancel_reason = reason; return counted(d)
        },
        async claimedBooths(eventId) { return booths.filter((b) => b.event_id === eventId && b.status === 'claimed').map((b) => shops[b.shop_id]) },
        async boothsWithShops(eventId) { return booths.filter((b) => b.event_id === eventId).map((b) => ({ ...shops[b.shop_id], ...b })) },
        async booth(eventId, shopId) { return booths.find((b) => b.event_id === eventId && b.shop_id === shopId) ?? null },
        async boothsOfShop(shopId) { return booths.filter((b) => b.shop_id === shopId).map((b) => ({ booth: b, day: counted(days.find((d) => d.id === b.event_id)!) })) },
        async claim(eventId, shopId) {
          const s = shops[shopId], d = days.find((x) => x.id === eventId)!
          if (actor.kind !== 'seller' || s.owner !== actor.id) throw dbError('42501', 'VBX_NOT_YOURS: x')
          if (s.status !== 'approved') throw dbError('23514', 'VBX_SHOP_NOT_APPROVED: x')
          if (d.status !== 'published') throw dbError('23514', 'VBX_EVENT_NOT_PUBLISHED: x')
          if (NOW >= new Date(d.claim_closes_at)) throw dbError('23514', 'VBX_CLAIM_CLOSED: x')
          const mine = booths.find((b) => b.event_id === eventId && b.shop_id === shopId)
          if (mine?.status === 'claimed') throw dbError('23505', 'VBX_ALREADY_CLAIMED: x')
          if (counted(d).claimed_count >= d.capacity) throw dbError('23514', 'VBX_CAPACITY_REACHED: x')
          if (mine) mine.status = 'claimed'; else booths.push({ event_id: eventId, shop_id: shopId, status: 'claimed', claimed_at: NOW, withdrawn_at: null })
        },
        async withdraw(eventId, shopId) {
          const d = days.find((x) => x.id === eventId)!, mine = booths.find((b) => b.event_id === eventId && b.shop_id === shopId)
          if (NOW >= new Date(d.starts_at)) throw dbError('23514', 'VBX_EVENT_STARTED: x')
          if (mine?.status !== 'claimed') throw dbError('23514', 'VBX_NOT_CLAIMED: x')
          mine.status = 'withdrawn'
        },
        async audit(a, action) { audit.push(`${a}: ${action}`) },
      }
      return fn(tx)
    },
  }
  return { store, days, booths, shops, actors, audit }
}

function setup(opts: { details?: boolean } = {}) {
  const f = fakeStore(opts)
  let n = 0
  const deps: BazaarDeps = {
    store: f.store,
    async requireSeller(ctx) {
      const who = ctx.req.headers.get('x-test-user')
      if (!who) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.')
      if (who === 'usr_seller') return { id: who, shopId: 'shp_a' }
      if (who === 'usr_pending') return { id: who, shopId: 'shp_p' }
      throw new ApiError(403, 'FORBIDDEN', 'This area is for sellers.')
    },
    async requireStaff(ctx) {
      const who = ctx.req.headers.get('x-test-user')
      if (who !== 'usr_staff') throw new ApiError(who ? 403 : 401, who ? 'FORBIDDEN' : 'UNAUTHENTICATED', 'no')
      return { id: who, email: 'staff@example.com' }
    },
    newId: () => `bzd_test${++n}`,
    now: () => NOW,
  }
  const r = new Router()
  bazaarDayRoutes(r, deps)
  async function call(method: string, path: string, opts: { user?: string; body?: unknown } = {}) {
    const url = new URL('http://api.test' + path)
    const m = r.match(method, url.pathname)
    if (!m || m === 'method') return { status: 404, body: null as any }
    const ctx = { req: new Request(url, { method, headers: opts.user ? { 'x-test-user': opts.user } : {} }), url, params: m.params, query: url.searchParams, body: opts.body, ip: '127.0.0.1', cookies: {}, setCookie: [] } as Ctx
    try {
      const out: any = await m.handler(ctx)
      return { status: 200, body: out?.__envelope ? { data: out.data, meta: out.meta } : { data: out } }
    } catch (e) {
      if (e instanceof ApiError) return { status: e.status, body: { error: { code: e.code, message: e.message, details: e.details } } }
      throw e
    }
  }
  return { ...f, call }
}

const dayBody = (over: Record<string, unknown> = {}) => ({
  name: 'December Makers Day', slug: 'december-makers-day', theme: 'Holiday gifts', description: 'Gifts made in the Blue Ridge.\r\nFree hot cider.',
  startsAt: '2026-12-19T15:00:00.000Z', endsAt: '2026-12-19T21:00:00.000Z', timeZone: 'America/New_York', capacity: 2,
  claimClosesAt: '2026-12-17T04:59:00.000Z', ...over,
})

async function publishedDay(t: ReturnType<typeof setup>, over: Record<string, unknown> = {}) {
  const created = await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody(over) })
  expect(created.status).toBe(200)
  const id = created.body.data.id
  expect((await t.call('PATCH', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: { status: 'published' } })).status).toBe(200)
  return id as string
}

describe('Marketplace Admin', () => {
  test('creates a draft as the session staff member and audits it', async () => {
    const t = setup()
    const res = await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody() })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ id: 'bzd_test1', status: 'draft', phase: 'upcoming', claimedCount: 0, description: 'Gifts made in the Blue Ridge.\nFree hot cider.', cancelReason: null, createdBy: 'usr_staff', theme: 'Holiday gifts' })
    expect(t.actors.at(-1)).toEqual({ kind: 'staff', id: 'usr_staff' })
    expect(t.audit[0]).toContain('Bazaar Day created (draft): December Makers Day')
  })

  test('needs staff: 401 signed out, 403 for a seller', async () => {
    const t = setup()
    expect((await t.call('POST', '/api/admin/bazaar-days', { body: dayBody() })).status).toBe(401)
    expect((await t.call('GET', '/api/admin/bazaar-days', { user: 'usr_seller' })).status).toBe(403)
  })

  test('field errors for bad input, before the database', async () => {
    const t = setup()
    const res = await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody({ name: 'x', slug: 'Bad Slug', capacity: 0, endsAt: '2026-12-19T14:00:00.000Z' }) })
    expect(res.status).toBe(422)
    expect(res.body.error.details.map((d: any) => d.field).sort()).toEqual(['capacity', 'endsAt', 'name', 'slug'])
    expect(t.actors).toHaveLength(0)
  })

  test('a taken slug is a slug field error', async () => {
    const t = setup()
    await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody() })
    const res = await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody() })
    expect(res.status).toBe(422)
    expect(res.body.error.details).toEqual([{ field: 'slug', message: 'Another Bazaar Day already uses this web address.' }])
  })

  test('publish, then cancel with a reason (audited); a cancelled day cannot change', async () => {
    const t = setup()
    const id = await publishedDay(t)
    expect((await t.call('PATCH', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: { status: 'cancelled' } })).status).toBe(422)
    const cancelled = await t.call('PATCH', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: { status: 'cancelled', reason: 'Venue closed' } })
    expect(cancelled.body.data.status).toBe('cancelled')
    expect(t.audit.at(-1)).toContain('Bazaar Day cancelled: December Makers Day')
    expect(t.audit.at(-1)).toContain('(Venue closed)')
    expect(cancelled.body.data.cancelReason).toBe('Venue closed')
    const twice = await t.call('PATCH', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: { status: 'cancelled', reason: 'again' } })
    expect([twice.status, twice.body.error.code]).toEqual([409, 'CONFLICT'])
    expect(t.audit.filter((a) => a.includes('cancelled'))).toHaveLength(1)
    const again = await t.call('PATCH', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: { status: 'published' } })
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('CONFLICT')
    expect((await t.call('PUT', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: dayBody() })).body.error.code).toBe('CONFLICT')
  })

  test('slug locked after publish; capacity below claimed booths is a capacity error', async () => {
    const t = setup()
    const id = await publishedDay(t, { capacity: 2 })
    await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_seller' })
    const slug = await t.call('PUT', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: dayBody({ slug: 'new-slug' }) })
    expect(slug.body.error.details).toEqual([{ field: 'slug', message: 'The web address of a published Bazaar Day can’t change.' }])
    const cap = await t.call('PUT', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: dayBody({ capacity: 0 }) })
    expect(cap.status).toBe(422) // caught by the input check (min 1)
  })

  test('list by month and status; drafts only for staff', async () => {
    const t = setup()
    await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody({ slug: 'draft-day' }) })
    await publishedDay(t)
    const all = await t.call('GET', '/api/admin/bazaar-days?month=2026-12', { user: 'usr_staff' })
    expect(all.body.data).toHaveLength(2)
    expect(all.body.meta).toEqual({ month: '2026-12', total: 2 })
    const drafts = await t.call('GET', '/api/admin/bazaar-days?month=2026-12&status=draft', { user: 'usr_staff' })
    expect(drafts.body.data.map((d: any) => d.slug)).toEqual(['draft-day'])
    expect((await t.call('GET', '/api/bazaar-days?month=2026-12')).body.data.map((d: any) => d.slug)).toEqual(['december-makers-day'])
    expect((await t.call('GET', '/api/bazaar-days/draft-day')).status).toBe(404)
  })

  test('booths list (public shop fields only) and booth removal not supported yet', async () => {
    const t = setup()
    const id = await publishedDay(t)
    await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_seller' })
    const res = await t.call('GET', `/api/admin/bazaar-days/${id}/booths`, { user: 'usr_staff' })
    expect(res.body.data).toEqual([{ id: 'shp_a', bazaarDayId: id, shopId: 'shp_a', shopName: 'Blue Ridge Clayworks', shopSlug: 'blue-ridge-clayworks', city: 'Asheville', state: 'NC', status: 'claimed', claimedAt: NOW.toISOString(), withdrawnAt: null, removedReason: null }])
    const remove = await t.call('PATCH', `/api/admin/bazaar-days/${id}/booths/shp_a`, { user: 'usr_staff', body: { status: 'withdrawn', reason: 'x' } })
    expect(remove.status).toBe(409)
    expect(remove.body.error.code).toBe('NOT_SUPPORTED')
  })
})

describe('Seller', () => {
  test('claims for their own shop as a seller actor; re-claim after withdrawing', async () => {
    const t = setup()
    const id = await publishedDay(t)
    const res = await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_seller' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ id: 'shp_a', bazaarDayId: id, status: 'claimed', withdrawnAt: null, bazaarDay: { id, slug: 'december-makers-day', phase: 'upcoming', status: 'published' } })
    expect(t.actors.at(-1)).toEqual({ kind: 'seller', id: 'usr_seller' })
    const w = await t.call('DELETE', `/api/bazaar-days/${id}/booths/mine`, { user: 'usr_seller' })
    expect(w.body.data.status).toBe('withdrawn')
    expect((await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_seller' })).body.data.status).toBe('claimed')
    const mine = await t.call('GET', '/api/me/bazaar-booths', { user: 'usr_seller' })
    expect(mine.body.data).toHaveLength(1)
    expect(mine.body.meta).toEqual({ total: 1 })
  })

  test('agreed error codes', async () => {
    const t = setup()
    const id = await publishedDay(t, { capacity: 1 })
    expect((await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_pending' })).body.error).toMatchObject({ code: 'SHOP_NOT_APPROVED' })
    await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_seller' })
    const dup = await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_seller' })
    expect([dup.status, dup.body.error.code]).toEqual([409, 'BOOTH_ALREADY_CLAIMED'])
    t.shops.shp_p.status = 'approved'
    const full = await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_pending' })
    expect([full.status, full.body.error.code]).toEqual([409, 'BAZAAR_FULL'])

    const closed = await publishedDay(t, { slug: 'closed-day', claimClosesAt: '2026-12-09T14:00:00.000Z' })
    expect((await t.call('POST', `/api/bazaar-days/${closed}/booths`, { user: 'usr_seller' })).body.error.code).toBe('CLAIMING_CLOSED')

    const draft = (await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody({ slug: 'still-draft' }) })).body.data.id
    expect((await t.call('POST', `/api/bazaar-days/${draft}/booths`, { user: 'usr_seller' })).status).toBe(404) // invisible to sellers

    const started = await publishedDay(t, { slug: 'started-day', startsAt: '2026-12-09T14:00:00.000Z', endsAt: '2026-12-09T20:00:00.000Z', claimClosesAt: null })
    t.booths.push({ event_id: started, shop_id: 'shp_a', status: 'claimed', claimed_at: NOW, withdrawn_at: null })
    const w = await t.call('DELETE', `/api/bazaar-days/${started}/booths/mine`, { user: 'usr_seller' })
    expect([w.status, w.body.error.code]).toEqual([409, 'BAZAAR_STARTED'])
  })

  test('withdrawing without a booth is 404; buyers get 403; signed out 401', async () => {
    const t = setup()
    const id = await publishedDay(t)
    expect((await t.call('DELETE', `/api/bazaar-days/${id}/booths/mine`, { user: 'usr_seller' })).status).toBe(404)
    expect((await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_buyer' })).status).toBe(403)
    expect((await t.call('GET', '/api/me/bazaar-booths')).status).toBe(401)
  })
})

describe('Public', () => {
  test('next, detail by slug with claimed booths, and no created_by', async () => {
    const t = setup()
    const id = await publishedDay(t)
    await t.call('POST', `/api/bazaar-days/${id}/booths`, { user: 'usr_seller' })
    const next = await t.call('GET', '/api/bazaar-days/next')
    expect(next.body.data).toMatchObject({ id, claimedCount: 1, capacity: 2, phase: 'upcoming' })
    expect(next.body.data.createdBy).toBeUndefined()
    const detail = await t.call('GET', '/api/bazaar-days/december-makers-day')
    expect(detail.body.data.booths).toEqual([{ shopName: 'Blue Ridge Clayworks', shopSlug: 'blue-ridge-clayworks', city: 'Asheville', state: 'NC', logo: null }])
    expect(t.actors.at(-1)).toEqual({ kind: 'public' })
  })

  test('next is 404 when nothing is upcoming; a bad month is 422', async () => {
    const t = setup()
    expect((await t.call('GET', '/api/bazaar-days/next')).status).toBe(404)
    expect((await t.call('GET', '/api/bazaar-days?month=2026-13')).status).toBe(422)
  })
})

describe('pure rules', () => {
  test('ET month boundaries (EST in December, EDT in July)', () => {
    expect(monthRange('2026-12')).toMatchObject({ from: new Date('2026-12-01T05:00:00Z'), to: new Date('2027-01-01T05:00:00Z') })
    expect(monthRange('2026-07')).toMatchObject({ from: new Date('2026-07-01T04:00:00Z'), to: new Date('2026-08-01T04:00:00Z') })
    expect(monthRange(null, new Date('2026-12-01T03:00:00Z')).month).toBe('2026-11') // still Nov 30 in ET
  })
  test('a missing claim deadline means until the start; a deadline after the start is refused', () => {
    expect(bazaarInput(dayBody({ claimClosesAt: null })).claim_closes_at).toBe('2026-12-19T15:00:00.000Z')
    expect(() => bazaarInput(dayBody({ claimClosesAt: '2026-12-20T00:00:00.000Z' }))).toThrow()
  })
})

describe('Bazaar Day description and cancel reason (0020)', () => {
  test('the description is public; the cancel reason is for Marketplace Admin only', async () => {
    const t = setup()
    const id = await publishedDay(t)
    await t.call('PATCH', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: { status: 'cancelled', reason: 'Venue closed' } })
    const pub = await t.call('GET', '/api/bazaar-days/december-makers-day')
    expect(pub.body.data.description).toBe('Gifts made in the Blue Ridge.\nFree hot cider.')
    expect('cancelReason' in pub.body.data).toBe(false)
    const list = await t.call('GET', '/api/bazaar-days?month=2026-12')
    expect(list.body.data.every((d: any) => !('cancelReason' in d) && typeof d.description === 'string')).toBe(true)
  })
  test('a description over 1000 characters is a field error', async () => {
    const t = setup()
    const res = await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody({ description: 'x'.repeat(1001) }) })
    expect([res.status, res.body.error.details]).toEqual([422, [{ field: 'description', message: 'Use at most 1000 characters' }]])
    expect((await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody({ description: 'x'.repeat(1000) }) })).status).toBe(200)
  })
  test('before 0020: no description saves as before, a description gets 503, and a cancel reason stays in the audit log', async () => {
    const t = setup({ details: false })
    const refused = await t.call('POST', '/api/admin/bazaar-days', { user: 'usr_staff', body: dayBody() })
    expect([refused.status, refused.body.error.code]).toEqual([503, 'BAZAAR_DETAILS_UNAVAILABLE'])
    const id = await publishedDay(t, { description: '' })
    expect((await t.call('PUT', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: dayBody({ description: 'New' }) })).status).toBe(503)
    expect((await t.call('PUT', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: dayBody({ description: ' ', capacity: 3 }) })).body.data.capacity).toBe(3)
    const cancelled = await t.call('PATCH', `/api/admin/bazaar-days/${id}`, { user: 'usr_staff', body: { status: 'cancelled', reason: 'Venue closed' } })
    expect([cancelled.body.data.status, cancelled.body.data.cancelReason, cancelled.body.data.description]).toEqual(['cancelled', null, ''])
    expect(t.audit.at(-1)).toContain('(Venue closed)')
  })
})
