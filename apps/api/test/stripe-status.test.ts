// Marketplace Admin › Stripe check (lib/stripe-status.ts, routes/admin-stripe.ts). In-memory Stripe fake; no network.
import { describe, expect, test } from 'bun:test'
import { ApiError, Router } from '../src/lib/http'
import { configChecks, keyKind, profileChecks, type StripeStatusEnv } from '../src/lib/stripe-status'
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
const call = async (deps: any, path = '/api/admin/stripe/status', method = 'GET', body: any = {}) => {
  const r = new Router(); adminStripeRoutes(r, deps)
  const url = new URL('http://api.test' + path), m = r.match(method, url.pathname) as any
  try { return { status: 200, data: await m.handler({ url, params: m.params, query: url.searchParams, body }) } } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code, details: e.details }; throw e }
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
    expect(res.data.checks.filter((c: any) => ['platformProfile', 'branding'].includes(c.key)).map((c: any) => c.ok)).toEqual([false, false])
    expect(f.calls.every((c) => c.method === 'GET')).toBe(true)
    expect(f.calls.filter((c) => c.path === '/account')).toHaveLength(1)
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
    expect(res).toMatchObject({ status: 403, code: 'FORBIDDEN' })
  })
  test('payout setups needing review: listed for settings:manage, without calling Stripe', async () => {
    const f = stripeFake(), list = { available: true, errorDetails: true, reviews: [{ shopId: 'shp_1', reason: 'Stripe refused the request.', providerError: { requestId: 'req_1' } }] }
    const res: any = await call({ env: () => env(), verified: () => true, stripe: f.stripe, authorize: async () => {}, connectReviews: async () => list }, '/api/admin/stripe/connect-reviews')
    expect(res).toEqual({ status: 200, data: list })
    expect(f.calls).toHaveLength(0)
    const refused = await call({ env: () => env(), verified: () => true, stripe: f.stripe, authorize: async () => { throw new ApiError(403, 'FORBIDDEN', 'No') }, connectReviews: async () => list }, '/api/admin/stripe/connect-reviews')
    expect(refused).toMatchObject({ status: 403, code: 'FORBIDDEN' })
  })
  test('without a review source the list is unavailable, not an error', async () => {
    const res: any = await call({ env: () => env(), verified: () => true, stripe: stripeFake().stripe, authorize: async () => {} }, '/api/admin/stripe/connect-reviews')
    expect(res.data).toEqual({ available: false, errorDetails: false, clearAvailable: false, reviews: [] })
  })
  test('clearing a refused payout setup: settings:manage, a short reason, the admin id passed on', async () => {
    const seen: any[] = [], deps = (authorize: any) => ({ env: () => env(), verified: () => true, stripe: stripeFake().stripe, authorize,
      clearConnect: async (shopId: string, admin: any, reason: any) => { seen.push({ shopId, admin, reason }); return { shopId, cleared: true } } })
    const path = '/api/admin/stripe/connect-reviews/shp_1/clear'
    expect(await call(deps(async () => ({ id: 'usr_admin1' })), path, 'POST', { reason: '  Stripe refused Accounts v1  ' })).toEqual({ status: 200, data: { shopId: 'shp_1', cleared: true } })
    expect(await call(deps(async () => ({ id: 'usr_admin1' })), path, 'POST', {})).toEqual({ status: 200, data: { shopId: 'shp_1', cleared: true } })
    expect(seen).toEqual([{ shopId: 'shp_1', admin: { id: 'usr_admin1' }, reason: 'Stripe refused Accounts v1' }, { shopId: 'shp_1', admin: { id: 'usr_admin1' }, reason: null }])
    expect(await call(deps(async () => ({ id: 'usr_admin1' })), path, 'POST', { reason: 'x'.repeat(301) })).toMatchObject({ status: 422, code: 'VALIDATION_ERROR', details: [{ field: 'reason' }] })
    expect(await call(deps(async () => ({ id: 'usr_admin1' })), path, 'POST', { reason: 42 })).toMatchObject({ status: 422, details: [{ field: 'reason' }] })
    expect(await call(deps(async () => ({ id: 'usr_admin1' })), '/api/admin/stripe/connect-reviews/shp%201/clear', 'POST', {})).toMatchObject({ status: 422, details: [{ field: 'shopId' }] })
    expect(await call(deps(async () => { throw new ApiError(403, 'FORBIDDEN', 'No') }), path, 'POST', {})).toEqual({ status: 403, code: 'FORBIDDEN', details: undefined })
    expect(seen).toHaveLength(2)
    expect(await call({ env: () => env(), verified: () => true, stripe: stripeFake().stripe, authorize: async () => ({ id: 'usr_admin1' }) }, path, 'POST', {})).toMatchObject({ status: 503, code: 'CONNECT_CLEAR_SCHEMA_REQUIRED' })
  })
  test('public details and branding shown to sellers: complete, partly missing, and never gating test payments', () => {
    const complete = { business_profile: { name: 'VoxBooths', url: 'https://voxbooths.example', support_email: 'support@voxbooths.example' },
      settings: { branding: { icon: 'file_icon1', logo: null, primary_color: '#1B63E0' } } }
    expect(profileChecks(complete)).toEqual([
      { key: 'platformProfile', label: 'Public details shown to sellers', ok: true, detail: 'VoxBooths · https://voxbooths.example' },
      { key: 'branding', label: 'Branding on payout setup', ok: true, detail: 'Icon and brand color #1B63E0 are set.' }])
    const empty = profileChecks({ business_profile: { url: 'http://voxbooths.example' }, settings: { branding: { primary_color: 'blue' } } })
    expect(empty[0]).toMatchObject({ ok: false, detail: 'Add a business name, a website (https) and a support email or phone in Stripe: Settings › Business › Public details.' })
    expect(empty[1]).toMatchObject({ ok: false, detail: 'Add an icon or logo and a brand color in Stripe: Settings › Business › Branding. Sellers see it when they set up payouts.' })
    expect(profileChecks({ business_profile: { ...complete.business_profile, support_email: null, support_phone: '+15555550100' }, settings: { branding: { logo: 'file_logo1' } } }).map((c) => c.ok)).toEqual([true, false])
    expect(profileChecks({}).map((c) => c.ok)).toEqual([false, false])
  })
  test('without an account answer the profile checks are left out', async () => {
    const res: any = await call({ env: () => env(), verified: () => true, stripe: async () => { throw new Error('down') }, authorize: async () => {} })
    expect(res.data.checks.some((c: any) => c.key === 'platformProfile' || c.key === 'branding')).toBe(false)
    expect(res.data.ready).toBe(false)
  })
})
