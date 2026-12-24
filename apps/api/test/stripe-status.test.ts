// Marketplace Admin › Stripe check (lib/stripe-status.ts, routes/admin-stripe.ts). In-memory Stripe fake; no network.
import { describe, expect, test } from 'bun:test'
import { ApiError, Router } from '../src/lib/http'
import { configChecks, keyKind, type StripeStatusEnv } from '../src/lib/stripe-status'
import { adminStripeRoutes } from '../src/routes/admin-stripe'
import type { StripeCall } from '../src/lib/stripe-tax'

const SECRET = 'sk_test_' + 'x'.repeat(24), PK = 'pk_test_' + 'y'.repeat(24), WH = 'whsec_' + 'z'.repeat(24)
const env = (over: Partial<StripeStatusEnv> = {}): StripeStatusEnv => ({ stripeSecretKey: SECRET, stripeWebhookSecret: WH, stripeTestPublishableKey: PK, stripeTestAccountId: 'acct_VOX1',
  stripeTestCredentialDigest: 'a'.repeat(64), paymentSafetyEnabled: true, premiumPriceId: 'price_P1', taxEnabled: true, ...over })
const stripeFake = (accountId = 'acct_VOX1'): { calls: any[]; stripe: StripeCall } => {
  const calls: any[] = []
  return { calls, stripe: async (path, _p, method) => {
    calls.push({ path, method })
    if (path === '/account') return { id: accountId, settings: { dashboard: { display_name: 'Voxlumedia' } } }
    if (path === '/v2/core/accounts') return { data: [], next_page_url: null }
    if (path.startsWith('/prices/')) return { id: 'price_P1', active: true, currency: 'usd', unit_amount: 1999, recurring: { interval: 'month', interval_count: 1 } }
    if (path === '/tax/settings') return { status: 'pending' }
    if (path === '/payment_method_domains') return { data: [{ domain_name: 'shop.example.com', apple_pay: { status: 'active' }, google_pay: { status: 'active' } }] }
    throw new Error('unexpected ' + path)
  } }
}
const call = async (deps: any, path = '/api/admin/stripe/status') => {
  const r = new Router(); adminStripeRoutes(r, deps)
  const url = new URL('http://api.test' + path), m = r.match('GET', url.pathname) as any
  try { return { status: 200, data: await m.handler({ url, params: m.params, query: url.searchParams, body: {} }) } } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code }; throw e }
}

describe('stripe status', () => {
  test('key kinds', () => {
    expect(keyKind('sk_test_1', 'sk_test_', 'sk_live_')).toBe('test')
    expect(keyKind('sk_live_1', 'sk_test_', 'sk_live_')).toBe('live')
    expect(keyKind('', 'sk_test_', 'sk_live_')).toBe('missing')
    expect(keyKind('abc', 'sk_test_', 'sk_live_')).toBe('invalid')
  })
  test('a live key is flagged and nothing secret is echoed', () => {
    const checks = configChecks(env({ stripeSecretKey: 'sk_live_' + 'q'.repeat(24) }), false)
    expect(checks.find((c) => c.key === 'secretKey')).toMatchObject({ ok: false })
    expect(JSON.stringify(checks)).not.toContain('q'.repeat(24))
  })
  test('the right account: ready, only GET calls, no key in the answer', async () => {
    const f = stripeFake()
    const res: any = await call({ env: () => env(), verified: () => true, stripe: f.stripe, authorize: async () => {} })
    expect(res.data).toMatchObject({ mode: 'test', accountId: 'acct_VOX1', accountName: 'Voxlumedia', checkedWithStripe: true, ready: true })
    expect(res.data.checks.find((c: any) => c.key === 'tax').ok).toBe(false)
    expect(res.data.checks.find((c: any) => c.key === 'wallets').detail).toBe('shop.example.com')
    expect(f.calls.every((c) => c.method === 'GET')).toBe(true)
    const text = JSON.stringify(res.data)
    for (const s of [SECRET, PK, WH]) expect(text).not.toContain(s)
  })
  test('the Connected accounts webhook secret is reported, never echoed, and does not gate test payments', async () => {
    const CW = 'whsec_' + 'c'.repeat(24)
    expect(configChecks(env(), true).find((c) => c.key === 'connectWebhookSecret')).toMatchObject({ ok: false, detail: expect.stringContaining('seller payout status') })
    const set = configChecks(env({ stripeConnectWebhookSecret: CW }), true)
    expect(set.find((c) => c.key === 'connectWebhookSecret')).toMatchObject({ ok: true, detail: 'Set.' })
    expect(JSON.stringify(set)).not.toContain(CW)
    const res: any = await call({ env: () => env(), verified: () => true, stripe: stripeFake().stripe, authorize: async () => {} })
    expect(res.data.ready).toBe(true)
  })
  test('a key from another account is not ready', async () => {
    const res: any = await call({ env: () => env(), verified: () => true, stripe: stripeFake('acct_OTHER').stripe, authorize: async () => {} })
    expect(res.data.ready).toBe(false)
    expect(res.data.checks.find((c: any) => c.key === 'account').detail).toContain('acct_OTHER')
  })
  test('unverified config never calls Stripe', async () => {
    const f = stripeFake()
    const res: any = await call({ env: () => env(), verified: () => false, stripe: f.stripe, authorize: async () => {} })
    expect(res.data).toMatchObject({ checkedWithStripe: false, ready: false })
    expect(f.calls.length).toBe(0)
  })
  test('staff without settings:manage are refused', async () => {
    const res = await call({ env: () => env(), verified: () => true, stripe: stripeFake().stripe, authorize: async () => { throw new ApiError(403, 'FORBIDDEN', 'No') } })
    expect(res).toEqual({ status: 403, code: 'FORBIDDEN' })
  })
  test('payout setups needing review: listed for settings:manage, without calling Stripe', async () => {
    const f = stripeFake(), list = { available: true, errorDetails: true, reviews: [{ shopId: 'shp_1', reason: 'Stripe refused the request.', providerError: { requestId: 'req_1' } }] }
    const res: any = await call({ env: () => env(), verified: () => true, stripe: f.stripe, authorize: async () => {}, connectReviews: async () => list }, '/api/admin/stripe/connect-reviews')
    expect(res).toEqual({ status: 200, data: list })
    expect(f.calls).toHaveLength(0)
    const refused = await call({ env: () => env(), verified: () => true, stripe: f.stripe, authorize: async () => { throw new ApiError(403, 'FORBIDDEN', 'No') }, connectReviews: async () => list }, '/api/admin/stripe/connect-reviews')
    expect(refused).toEqual({ status: 403, code: 'FORBIDDEN' })
  })
  test('without a review source the list is unavailable, not an error', async () => {
    const res: any = await call({ env: () => env(), verified: () => true, stripe: stripeFake().stripe, authorize: async () => {} }, '/api/admin/stripe/connect-reviews')
    expect(res.data).toEqual({ available: false, errorDetails: false, reviews: [] })
  })
})
