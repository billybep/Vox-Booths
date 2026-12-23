// Seller plans (lib/subscriptions.ts, routes/subscriptions.ts). Synthetic fixtures only: Stripe and the database are
// in-memory fakes; no network, no PostgreSQL.
import { describe, expect, test } from 'bun:test'
import { ApiError, Router } from '../src/lib/http'
import { priceMatchesPlan, readPremiumPriceId, snapshotOf, subscriptionDto, subscriptionService, type SubscriptionRow, type SubscriptionStore, type StripeSubscriptionSnapshot } from '../src/lib/subscriptions'
import { subscriptionRoutes } from '../src/routes/subscriptions'
import { onboardingChecklist } from '../src/lib/seller-onboarding'

const PRICE = 'price_premium1999'
const price = (over: any = {}) => ({ id: PRICE, object: 'price', active: true, currency: 'usd', unit_amount: 1999, type: 'recurring', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' }, ...over })
const sub = (over: any = {}) => ({ id: 'sub_A1', object: 'subscription', customer: 'cus_A1', status: 'active', cancel_at_period_end: false, livemode: false, metadata: { shop_id: 'shp_1' },
  items: { data: [{ quantity: 1, price: price(), current_period_end: 1799000000 }] }, ...over })

function world(opts: { priceId?: string | null; ready?: boolean; stripePrice?: any; subscription?: any } = {}) {
  const rows = new Map<string, SubscriptionRow>()
  const calls: { path: string; params: any; method: string; key?: string }[] = []
  let customers = 0
  const blank = (shop_id: string): SubscriptionRow => ({ shop_id, plan: 'starter', starter_chosen_at: null, stripe_customer_id: null, stripe_subscription_id: null, status: 'none',
    price_cents: null, current_period_end: null, cancel_at_period_end: false, livemode: false, last_event_at: null })
  const store: SubscriptionStore = {
    async get(id) { return rows.get(id) ?? null },
    async byCustomer(c) { return [...rows.values()].find((r) => r.stripe_customer_id === c) ?? null },
    async chooseStarter(id) { const r = rows.get(id) ?? blank(id); r.starter_chosen_at ??= '2026-12-15T00:00:00Z'; rows.set(id, r) },
    async linkCustomer(id, c) { const r = rows.get(id) ?? blank(id); r.stripe_customer_id ??= c; rows.set(id, r); return r.stripe_customer_id! },
    async apply(id, s: StripeSubscriptionSnapshot) {
      const r = rows.get(id); if (!r) return false
      if (r.last_event_at && new Date(r.last_event_at) > s.eventAt) return false
      Object.assign(r, { plan: ['trialing', 'active', 'past_due'].includes(s.status) ? 'premium' : 'starter', stripe_subscription_id: s.subscriptionId, status: s.status, price_cents: s.priceCents,
        current_period_end: s.currentPeriodEnd, cancel_at_period_end: s.cancelAtPeriodEnd, last_event_at: s.eventAt })
      return true
    },
  }
  const stripe = async (path: string, params: any = {}, method = 'POST', options: any = {}) => {
    calls.push({ path, params, method, key: options.idempotencyKey })
    if (path.startsWith('/prices/')) return opts.stripePrice ?? price()
    if (path === '/customers') { customers++; return { id: 'cus_A1' } }
    if (path === '/checkout/sessions') return { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' }
    if (path === '/billing_portal/sessions') return { id: 'bps_1', url: 'https://billing.stripe.com/p/session/1' }
    if (path.startsWith('/subscriptions/')) return opts.subscription ?? sub()
    throw new Error('unexpected ' + path)
  }
  const service = subscriptionService({ store, stripe, priceId: opts.priceId === undefined ? PRICE : opts.priceId, stripeReady: () => opts.ready ?? true, webUrl: 'https://web.test' })
  return { rows, calls, service, customers: () => customers }
}
const shop = { id: 'shp_1', name: 'Clay Co' }, owner = { id: 'usr_1', email: 'maker@example.com' }
const code = async (p: Promise<unknown>) => { try { await p; return 'ok' } catch (e) { return e instanceof ApiError ? `${e.status} ${e.code}` : String(e) } }

describe('plan rules', () => {
  test('the Stripe price must be exactly $19.99 USD a month', () => {
    expect(priceMatchesPlan(price())).toBe(true)
    for (const bad of [{ unit_amount: 1990 }, { currency: 'cad' }, { active: false }, { recurring: { interval: 'year' } }, { recurring: { interval: 'month', interval_count: 3 } }, { type: 'one_time' }])
      expect(priceMatchesPlan(price(bad))).toBe(false)
  })
  test('STRIPE_PREMIUM_PRICE_ID: empty means off, malformed is refused', () => {
    expect(readPremiumPriceId({})).toBeNull()
    expect(readPremiumPriceId({ STRIPE_PREMIUM_PRICE_ID: ' price_abc ' })).toBe('price_abc')
    expect(() => readPremiumPriceId({ STRIPE_PREMIUM_PRICE_ID: 'prod_abc' })).toThrow()
  })
  test('a snapshot keeps only a single-item Premium subscription', () => {
    const at = new Date('2026-12-15T00:00:00Z')
    expect(snapshotOf(sub(), PRICE, at)).toMatchObject({ subscriptionId: 'sub_A1', customerId: 'cus_A1', status: 'active', priceCents: 1999, currentPeriodEnd: new Date(1799000000 * 1000) })
    expect(snapshotOf(sub({ items: { data: [{ quantity: 1, price: price({ id: 'price_other' }) }] } }), PRICE, at)).toBeNull()
    expect(snapshotOf(sub({ items: { data: [{ quantity: 2, price: price() }] } }), PRICE, at)).toBeNull()
    expect(snapshotOf(sub({ status: 'weird' }), PRICE, at)).toBeNull()
    expect(snapshotOf(sub({ customer: { id: 'cus_X' } }), PRICE, at)?.customerId).toBe('cus_X')
  })
  test('the DTO: Starter by default; Premium while active, trialing or past due', () => {
    expect(subscriptionDto(null, false)).toMatchObject({ available: false, plan: 'starter', chosen: false, status: 'none', priceCents: 1999, interval: 'month', canManage: false })
    const r: any = { status: 'past_due', starter_chosen_at: null, stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', current_period_end: '2027-01-15T00:00:00Z', cancel_at_period_end: true }
    expect(subscriptionDto(r, true)).toMatchObject({ plan: 'premium', chosen: true, cancelAtPeriodEnd: true, currentPeriodEnd: '2027-01-15T00:00:00.000Z', canManage: true })
    expect(subscriptionDto({ ...r, status: 'canceled' }, true).plan).toBe('starter')
  })
})

describe('service', () => {
  test('off without a price id or without Stripe: checkout and billing answer 503', async () => {
    expect(await code(world({ priceId: null }).service.checkout(shop, owner))).toBe('503 SUBSCRIPTIONS_UNAVAILABLE')
    expect(await code(world({ ready: false }).service.portal('shp_1'))).toBe('503 SUBSCRIPTIONS_UNAVAILABLE')
    expect((await world({ ready: false }).service.status('shp_1')).available).toBe(false)
  })
  test('checkout checks the price, creates one customer per shop and returns the Stripe URL', async () => {
    const w = world()
    expect(await w.service.checkout(shop, owner)).toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    const customer = w.calls.find((c) => c.path === '/customers')!
    expect(customer.key).toBe('vbx-sub-customer:shp_1')
    expect(customer.params.metadata).toEqual({ shop_id: 'shp_1', owner_id: 'usr_1' })
    const session = w.calls.find((c) => c.path === '/checkout/sessions')!.params
    expect(session).toMatchObject({ mode: 'subscription', customer: 'cus_A1', client_reference_id: 'shp_1', line_items: { 0: { price: PRICE, quantity: 1 } },
      subscription_data: { metadata: { shop_id: 'shp_1' } }, success_url: 'https://web.test/studio/plan?checkout=success' })
    await w.service.checkout(shop, owner)
    expect(w.customers()).toBe(1)
  })
  test('a Stripe price that drifted from $19.99 stops checkout before any customer is made', async () => {
    const w = world({ stripePrice: price({ unit_amount: 2499 }) })
    expect(await code(w.service.checkout(shop, owner))).toBe('503 SUBSCRIPTION_PRICE_MISMATCH')
    expect(w.customers()).toBe(0)
  })
  test('an active plan cannot start a second checkout or move to Starter', async () => {
    const w = world()
    await w.service.checkout(shop, owner)
    expect(await w.service.syncFromStripe('sub_A1', new Date('2026-12-15T00:00:00Z'))).toBe('applied')
    expect((await w.service.status('shp_1')).plan).toBe('premium')
    expect(await code(w.service.checkout(shop, owner))).toBe('409 SUBSCRIPTION_EXISTS')
    expect(await code(w.service.chooseStarter('shp_1'))).toBe('409 SUBSCRIPTION_ACTIVE')
  })
  test('staying on Starter marks the choice without calling Stripe', async () => {
    const w = world()
    const out = await w.service.chooseStarter('shp_1')
    expect(out).toMatchObject({ plan: 'starter', chosen: true })
    expect(w.calls).toHaveLength(0)
  })
  test('the billing portal needs a Stripe customer', async () => {
    const w = world()
    expect(await code(w.service.portal('shp_1'))).toBe('409 NO_BILLING_ACCOUNT')
    await w.service.checkout(shop, owner)
    expect(await w.service.portal('shp_1')).toEqual({ url: 'https://billing.stripe.com/p/session/1' })
  })
})

describe('sync from Stripe', () => {
  test('an unknown customer is retried later; another shop in metadata is refused', async () => {
    expect(await code(world().service.syncFromStripe('sub_A1', new Date()))).toBe('503 SUBSCRIPTION_NOT_LINKED')
    const w = world({ subscription: sub({ metadata: { shop_id: 'shp_other' } }) })
    await w.service.checkout(shop, owner)
    expect(await code(w.service.syncFromStripe('sub_A1', new Date()))).toBe('409 SUBSCRIPTION_SHOP_MISMATCH')
  })
  test('another price, a bad id, or no price id: ignored', async () => {
    const w = world({ subscription: sub({ items: { data: [{ quantity: 1, price: price({ id: 'price_x' }) }] } }) })
    await w.service.checkout(shop, owner)
    expect(await w.service.syncFromStripe('sub_A1', new Date())).toBe('ignored')
    expect(await w.service.syncFromStripe('nope', new Date())).toBe('ignored')
    expect(await world({ priceId: null }).service.syncFromStripe('sub_A1', new Date())).toBe('ignored')
  })
  test('an older event after a newer one is stale; a cancellation ends Premium', async () => {
    const w = world()
    await w.service.checkout(shop, owner)
    expect(await w.service.syncFromStripe('sub_A1', new Date('2026-12-15T10:00:00Z'))).toBe('applied')
    expect(await w.service.syncFromStripe('sub_A1', new Date('2026-12-15T09:00:00Z'))).toBe('stale')
    const ended = world({ subscription: sub({ status: 'canceled' }) })
    await ended.service.checkout(shop, owner)
    await ended.service.syncFromStripe('sub_A1', new Date())
    expect((await ended.service.status('shp_1')).plan).toBe('starter')
  })
})

describe('routes', () => {
  function routes(service: any, missing = false) {
    const audits: string[] = []
    const r = new Router()
    const wrap = (fn: any) => async (...a: any[]) => { if (missing) throw Object.assign(new Error('relation'), { errno: '42P01' }); return fn(...a) }
    subscriptionRoutes(r, {
      service: { ...service, status: wrap(service.status), chooseStarter: wrap(service.chooseStarter), checkout: wrap(service.checkout), portal: wrap(service.portal) },
      async requireSellerShop() { return { shop, user: owner } }, async audit(_a, action) { audits.push(action) },
    })
    const call = async (method: string, path: string) => {
      const url = new URL('http://api.test' + path), m = r.match(method, url.pathname) as any
      try { return { status: 200, data: await m.handler({ url, params: m.params, query: url.searchParams, body: {} }) } } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code }; throw e }
    }
    return { call, audits }
  }
  test('GET, starter, checkout and portal for the signed-in shop', async () => {
    const { call, audits } = routes(world().service)
    expect((await call('GET', '/api/seller/subscription')).data).toMatchObject({ available: true, plan: 'starter', chosen: false })
    expect((await call('POST', '/api/seller/subscription/checkout')).data.url).toStartWith('https://checkout.stripe.com/')
    expect((await call('POST', '/api/seller/subscription/portal')).data.url).toStartWith('https://billing.stripe.com/')
    expect(audits).toEqual(['Shop shp_1: started Premium Booth checkout'])
  })
  test('before migration 0023: Starter on read, 503 FEATURE_UNAVAILABLE on write', async () => {
    const { call } = routes(world().service, true)
    expect((await call('GET', '/api/seller/subscription')).data).toMatchObject({ available: false, plan: 'starter' })
    expect(await call('POST', '/api/seller/subscription/starter')).toEqual({ status: 503, code: 'FEATURE_UNAVAILABLE' })
  })
})

describe('launch checklist', () => {
  const base = { shop: { logo: 'l', cover: 'c', tagline: 't', story: 's' }, verificationStatus: 'verified', payoutStatus: 'active', publishedPhotoCounts: [3], storeHoursWindows: 1, hasBooth: false, bazaarDayOpen: false }
  test('the plan step appears only while Premium is offered (or a plan was chosen)', () => {
    expect(onboardingChecklist(base).steps.map((s) => s.key)).not.toContain('plan')
    const offered = onboardingChecklist({ ...base, plan: { available: true, chosen: false } })
    expect(offered.steps.map((s) => s.key)).toEqual(['booth', 'verification', 'payouts', 'plan', 'product', 'storeHours'])
    expect(offered.next).toBe('plan')
    expect(onboardingChecklist({ ...base, plan: { available: true, chosen: true } }).next).toBeNull()
  })
})
