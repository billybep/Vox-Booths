// Bazaar Day routes (schema: migrations 0015-0016; contract: docs/API_CONTRACT.md "Bazaar Days").
//
// Public: the calendar and one day with its claimed booths. Seller (My Shop Dashboard): claim and withdraw a booth for
// their own shop, and list their booths. Marketplace Admin (settings:manage): schedule, edit, publish and cancel.
//
// The actor written to the database is always the signed-in user from the session. A seller always acts for their own
// shop (from the session); no route takes a shop id from the request, so another shop cannot be named.
import { Router, fail, notFound, ok, type Ctx } from '../lib/http'
import type { Actor, BazaarStore, BazaarTx } from '../lib/bazaar-store'
import {
  adminBazaarDay, adminBooth, bazaarInput, monthRange, myBooth, publicBazaarDay, publicBooth, rethrowBazaarError, statusChange,
} from '../lib/bazaar-days'

export interface BazaarDeps {
  store: BazaarStore
  /** The signed-in seller and their shop id, or 401/403. */
  requireSeller(ctx: Ctx): Promise<{ id: string; shopId: string }>
  /** Signed-in staff with settings:manage, or 401/403. `email` is the audit log's actor. */
  requireStaff(ctx: Ctx): Promise<{ id: string; email: string }>
  newId(): string
  now(): Date
}

let cached: Promise<BazaarDeps> | null = null
/** The real dependencies, imported lazily so loading this module (in unit tests) never builds a database client. */
const realDeps = (): Promise<BazaarDeps> => (cached ??= (async () => {
  const [{ sql, uid }, { requireUser, requirePermission }, { createBazaarStore }] =
    await Promise.all([import('../lib/db'), import('../lib/auth'), import('../lib/bazaar-store')])
  return {
    store: createBazaarStore(sql as any),
    // Any seller account with a shop may call; whether the shop is approved is the database's decision (SHOP_NOT_APPROVED).
    async requireSeller(ctx) {
      const u = await requireUser(ctx)
      if (u.role !== 'seller' || !u.shopId) fail(403, 'FORBIDDEN', 'This area is for sellers.')
      return { id: u.id, shopId: u.shopId! }
    },
    async requireStaff(ctx) { const u = await requirePermission(ctx, 'settings:manage'); return { id: u.id, email: u.email } },
    newId: () => uid('bzd'),
    now: () => new Date(),
  }
})())

/**
 * Whether this write names the 0020 columns. Before 0020 is applied a day without a description saves as before; one
 * with a description is refused with 503, so nothing the admin typed is silently dropped.
 */
async function detailsFor(tx: BazaarTx, input: { description: string }): Promise<boolean> {
  if (await tx.hasDetails()) return true
  if (input.description) fail(503, 'BAZAAR_DETAILS_UNAVAILABLE', 'Bazaar Day descriptions aren’t available yet. Save it without a description.')
  return false
}

async function run<T>(store: BazaarStore, actor: Actor, fn: (tx: BazaarTx) => Promise<T>): Promise<T> {
  try { return await store.transaction(actor, fn) } catch (e) { rethrowBazaarError(e) }
}
const PUBLIC: Actor = { kind: 'public' }

export function bazaarDayRoutes(r: Router, injected?: BazaarDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())

  // ---------------- Public ----------------

  // ?month=YYYY-MM (ET; default: this month). Published and cancelled days; drafts are never listed (RLS).
  r.get('/api/bazaar-days', async (ctx) => {
    const { store, now } = await deps()
    const t = now(), { month, from, to } = monthRange(ctx.query.get('month'), t)
    const rows = await run(store, PUBLIC, (tx) => tx.days({ from, to }))
    return ok(rows.map((d) => publicBazaarDay(d, t)), { month, total: rows.length })
  })

  // Registered before '/api/bazaar-days/:idOrSlug' (same segment count; the router takes the first match).
  r.get('/api/bazaar-days/next', async () => {
    const { store, now } = await deps()
    const t = now(), day = await run(store, PUBLIC, (tx) => tx.nextDay(t))
    if (!day) notFound('Upcoming Bazaar Day')
    return publicBazaarDay(day!, t)
  })

  r.get('/api/bazaar-days/:idOrSlug', async (ctx) => {
    const { store, now } = await deps()
    const t = now()
    return run(store, PUBLIC, async (tx) => {
      const day = await tx.day(ctx.params.idOrSlug)
      if (!day) notFound('Bazaar Day')
      return { ...publicBazaarDay(day!, t), booths: (await tx.claimedBooths(day!.id)).map(publicBooth) }
    })
  })

  // ---------------- Seller ----------------

  // Claim a booth for the caller's own shop. Quota, deadline, status and approval are decided by claim_bazaar_booth.
  r.post('/api/bazaar-days/:id/booths', async (ctx) => {
    const { store, requireSeller, now } = await deps()
    const me = await requireSeller(ctx)
    return run(store, { kind: 'seller', id: me.id }, async (tx) => {
      const day = await tx.day(ctx.params.id)
      if (!day) notFound('Bazaar Day')
      await tx.claim(day!.id, me.shopId)
      return myBooth((await tx.booth(day!.id, me.shopId))!, (await tx.day(day!.id))!, now())
    })
  })

  // Withdraw the caller's own booth (before the day starts; withdraw_bazaar_booth decides).
  r.delete('/api/bazaar-days/:id/booths/mine', async (ctx) => {
    const { store, requireSeller, now } = await deps()
    const me = await requireSeller(ctx)
    return run(store, { kind: 'seller', id: me.id }, async (tx) => {
      const day = await tx.day(ctx.params.id)
      if (!day) notFound('Bazaar Day')
      await tx.withdraw(day!.id, me.shopId)
      return myBooth((await tx.booth(day!.id, me.shopId))!, (await tx.day(day!.id))!, now())
    })
  })

  r.get('/api/me/bazaar-booths', async (ctx) => {
    const { store, requireSeller, now } = await deps()
    const me = await requireSeller(ctx)
    const t = now()
    const rows = await run(store, { kind: 'seller', id: me.id }, (tx) => tx.boothsOfShop(me.shopId))
    return ok(rows.map(({ booth, day }) => myBooth(booth, day, t)), { total: rows.length })
  })

  // ---------------- Marketplace Admin ----------------

  r.get('/api/admin/bazaar-days', async (ctx) => {
    const { store, requireStaff, now } = await deps()
    const me = await requireStaff(ctx)
    const t = now(), { month, from, to } = monthRange(ctx.query.get('month'), t)
    const status = ctx.query.get('status')
    if (status && !['draft', 'published', 'cancelled'].includes(status)) fail(422, 'VALIDATION_ERROR', 'Please check the highlighted fields.', [{ field: 'status', message: 'Use draft, published or cancelled' }])
    const rows = await run(store, { kind: 'staff', id: me.id }, (tx) => tx.days({ from, to, status }))
    return ok(rows.map((d) => adminBazaarDay(d, t)), { month, total: rows.length })
  })

  r.post('/api/admin/bazaar-days', async (ctx) => {
    const { store, requireStaff, newId, now } = await deps()
    const me = await requireStaff(ctx)
    const input = bazaarInput(ctx.body)
    return run(store, { kind: 'staff', id: me.id }, async (tx) => {
      const day = await tx.insertDay(newId(), input, await detailsFor(tx, input))
      await tx.audit(me.email, `Bazaar Day created (draft): ${day.name} [${day.id}]`)
      return adminBazaarDay(day, now())
    })
  })

  r.get('/api/admin/bazaar-days/:id', async (ctx) => {
    const { store, requireStaff, now } = await deps()
    const me = await requireStaff(ctx)
    const day = await run(store, { kind: 'staff', id: me.id }, (tx) => tx.day(ctx.params.id))
    if (!day) notFound('Bazaar Day')
    return adminBazaarDay(day!, now())
  })

  r.put('/api/admin/bazaar-days/:id', async (ctx) => {
    const { store, requireStaff, now } = await deps()
    const me = await requireStaff(ctx)
    const input = bazaarInput(ctx.body)
    return run(store, { kind: 'staff', id: me.id }, async (tx) => {
      const day = await tx.day(ctx.params.id, true)
      if (!day) notFound('Bazaar Day')
      const saved = await tx.updateDay(day!.id, input, await detailsFor(tx, input))
      await tx.audit(me.email, `Bazaar Day updated: ${saved.name} [${saved.id}]`)
      return adminBazaarDay(saved, now())
    })
  })

  // { status: 'published' } or { status: 'cancelled', reason }. The reason is stored on the day (0020; staff-facing) and
  // always written to the audit log, which is its only record before 0020 is applied.
  r.patch('/api/admin/bazaar-days/:id', async (ctx) => {
    const { store, requireStaff, now } = await deps()
    const me = await requireStaff(ctx)
    const change = statusChange(ctx.body)
    return run(store, { kind: 'staff', id: me.id }, async (tx) => {
      const day = await tx.day(ctx.params.id, true)
      if (!day) notFound('Bazaar Day')
      // The database treats an unchanged status as a no-op; the API reports it, so a double click is not audited twice.
      if (day!.status === change.status) fail(409, 'CONFLICT', `This Bazaar Day is already ${change.status}.`)
      const reason = change.status === 'cancelled' && await tx.hasDetails() ? change.reason : null
      const saved = await tx.setStatus(day!.id, change.status, reason)
      await tx.audit(me.email, `Bazaar Day ${change.status}: ${saved.name} [${saved.id}]${change.reason ? ` (${change.reason})` : ''}`)
      return adminBazaarDay(saved, now())
    })
  })

  r.get('/api/admin/bazaar-days/:id/booths', async (ctx) => {
    const { store, requireStaff } = await deps()
    const me = await requireStaff(ctx)
    return run(store, { kind: 'staff', id: me.id }, async (tx) => {
      const day = await tx.day(ctx.params.id)
      if (!day) notFound('Bazaar Day')
      const rows = await tx.boothsWithShops(day!.id)
      return ok(rows.map(adminBooth), { total: rows.length })
    })
  })

  // Removing a seller's booth is not possible yet: 0016 lets only the seller withdraw (withdraw_bazaar_booth requires a
  // seller actor and vb_app has no write grant on event_booths). Answered explicitly so the web can explain it.
  r.patch('/api/admin/bazaar-days/:id/booths/:boothId', async (ctx) => {
    const { requireStaff } = await deps()
    await requireStaff(ctx)
    fail(409, 'NOT_SUPPORTED', 'Marketplace Admin cannot remove a booth yet. Ask the seller to withdraw it.')
  })
}
