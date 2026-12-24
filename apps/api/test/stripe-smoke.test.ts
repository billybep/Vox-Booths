// Stripe sandbox smoke test (lib/stripe-smoke.ts) against an in-memory Stripe fake: the production builders are sent, a
// failure reports Stripe's own message and request id, dependent steps are skipped, and clean-up never fails the run.
import { describe, expect, test } from 'bun:test'
import { runStripeSmoke, smokeReport, stripeSays, type SmokeEnv } from '../src/lib/stripe-smoke'
import { validConnectCreation } from '../src/lib/connect-policy'
import { validIntentCreation } from '../src/lib/stripe-payment-profile'

const ENV: SmokeEnv = { stripeTestAccountId: 'acct_VOX1', stripeTestCredentialDigest: 'd'.repeat(64), apiVersion: '2026-10-28.endive', webUrl: 'https://voxbooths.example' }
let n = 0
const ids = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
const refused = (message: string, status = 400) => Object.assign(new Error('refused'), { httpStatus: status, code: 'PARAMETER_INVALID',
  providerError: { type: 'invalid_request_error', code: 'parameter_invalid', param: 'identity[country]', message, requestId: 'req_SMOKE1' } })
function fake(fail: Record<string, Error> = {}) {
  const calls: any[] = []
  const request = async (path: string, params: any = {}, method = 'POST', options: any = {}) => {
    calls.push({ path, params, method, options })
    const key = method + ' ' + path.replace(/acct_\w+|pi_\w+/g, ':id')
    if (fail[key]) throw fail[key]
    if (key === 'GET /account') return { object: 'account', id: 'acct_VOX1', settings: { dashboard: { display_name: 'Voxlumedia' } } }
    if (key === 'POST /v2/core/accounts') { await options.beforeConnectDispatch(); return { id: 'acct_SMOKE1', object: 'v2.core.account', created: new Date().toISOString(), metadata: params.metadata, applied_configurations: ['recipient'] } }
    if (key === 'POST /v2/core/account_links') return { object: 'v2.core.account_link', account: params.account, url: 'https://connect.stripe.com/setup/e/' + params.account + '/x', expires_at: new Date(Date.now() + 300_000).toISOString() }
    if (key === 'GET /v2/core/accounts/:id') return { id: 'acct_SMOKE1', object: 'v2.core.account', metadata: {}, configuration: { recipient: { applied: true } } }
    if (key === 'POST /payment_intents') return { id: 'pi_SMOKE1', status: 'requires_payment_method' }
    if (key === 'POST /payment_intents/:id/confirm') return { id: 'pi_SMOKE1', status: 'succeeded' }
    if (key === 'POST /refunds') return { id: 're_SMOKE1', status: 'succeeded' }
    if (key === 'POST /v2/core/accounts/:id/close') return { id: 'acct_SMOKE1' }
    throw new Error('unexpected ' + key)
  }
  return { calls, request }
}

describe('Stripe smoke test', () => {
  test('every step passes with the production requests, and the account is closed', async () => {
    const f = fake(), steps = await runStripeSmoke(f.request, ENV, ids)
    expect(steps.map((s) => [s.name, s.status])).toEqual([['Platform account', 'pass'], ['Seller account (Accounts v2)', 'pass'], ['Onboarding link', 'pass'],
      ['Seller status read', 'pass'], ['Card payment', 'pass'], ['Refund', 'pass'], ['Clean-up', 'pass']])
    const create = f.calls.find((c) => c.path === '/v2/core/accounts' && c.method === 'POST')
    expect(validConnectCreation(create.params, create.options.idempotencyKey)).toBe(true)
    expect(create.params.metadata.shop_id).toMatch(/^smoke_/)
    expect(create.options.connectIdentity).toEqual({ platformAccountId: 'acct_VOX1', apiVersion: '2026-10-28.endive', credentialDigest: 'd'.repeat(64) })
    const pi = f.calls.find((c) => c.path === '/payment_intents')
    expect(validIntentCreation(pi.params, pi.options.idempotencyKey, false)).toBe(true)
    expect(pi.params).toMatchObject({ amount: 1234, currency: 'usd', allowed_payment_method_types: ['card'] })
    expect(f.calls.find((c) => c.path.endsWith('/confirm')).params).toEqual({ payment_method: 'pm_card_visa' })
    expect(f.calls.filter((c) => c.method === 'POST').every((c) => typeof c.options.idempotencyKey === 'string')).toBe(true)
    expect(f.calls.some((c) => c.path === '/accounts')).toBe(false)
    expect(f.calls.at(-1)).toMatchObject({ path: '/v2/core/accounts/acct_SMOKE1/close', method: 'POST', params: { applied_configurations: ['recipient'] } })
    expect(smokeReport(steps)).toEqual({ ok: true, text: expect.stringContaining('All Stripe steps passed.') })
  })
  test('a refusal shows what Stripe said and its request id, and dependent steps are skipped', async () => {
    const f = fake({ 'POST /v2/core/accounts': refused('Stripe no longer recommends Accounts v1 for new Connect integrations.') })
    const steps = await runStripeSmoke(f.request, ENV, ids)
    expect(steps.find((s) => s.name === 'Seller account (Accounts v2)')).toEqual({ name: 'Seller account (Accounts v2)', status: 'fail',
      detail: 'Stripe said: "Stripe no longer recommends Accounts v1 for new Connect integrations." [parameter_invalid · identity[country]] (HTTP 400, req_SMOKE1)' })
    expect(steps.filter((s) => s.status === 'skip').map((s) => s.name)).toEqual(['Onboarding link', 'Seller status read'])
    expect(steps.find((s) => s.name === 'Card payment')!.status).toBe('pass')
    expect(steps.some((s) => s.name === 'Clean-up')).toBe(false)
    const report = smokeReport(steps)
    expect(report.ok).toBe(false)
    expect(report.text).toContain('FAIL  Seller account (Accounts v2): Stripe said:')
    expect(report.text).toContain('1 step failed: do not deploy')
  })
  test('a key from another account stops everything after the first step', async () => {
    const f = fake(); const request = async (path: string, ...rest: any[]) => path === '/account' ? { object: 'account', id: 'acct_OTHER' } : f.request(path, ...rest)
    const steps = await runStripeSmoke(request, ENV, ids)
    expect(steps[0]).toMatchObject({ status: 'fail', detail: expect.stringContaining('The key belongs to acct_OTHER, not acct_VOX1') })
    expect(steps.slice(1).every((s) => s.status === 'skip')).toBe(true)
    expect(f.calls).toHaveLength(0)
  })
  test('a payment that does not succeed fails, and its refund is skipped', async () => {
    const f = fake(); const request = async (path: string, p?: any, m?: string, o?: any) => path.endsWith('/confirm') ? { id: 'pi_SMOKE1', status: 'requires_action' } : f.request(path, p, m, o)
    const steps = await runStripeSmoke(request, ENV, ids)
    expect(steps.find((s) => s.name === 'Card payment')).toMatchObject({ status: 'fail', detail: expect.stringContaining('requires_action') })
    expect(steps.find((s) => s.name === 'Refund')!.status).toBe('skip')
  })
  test('a failed clean-up is a warning with what to do, not a failed run', async () => {
    const steps = await runStripeSmoke(fake({ 'POST /v2/core/accounts/:id/close': refused('Unrecognized request URL.', 404) }).request, ENV, ids)
    expect(steps.at(-1)).toMatchObject({ name: 'Clean-up', status: 'warn', detail: expect.stringContaining('Close acct_SMOKE1 in Stripe › Connected accounts.') })
    expect(smokeReport(steps).ok).toBe(true)
  })
  test('errors without a Stripe answer still say something useful', () => {
    expect(stripeSays({ code: 'PROVIDER_TIMEOUT' })).toBe('Error PROVIDER_TIMEOUT')
    expect(stripeSays({ httpStatus: 401, providerError: { message: 'Invalid API Key provided: [redacted]', requestId: null } })).toBe('Stripe said: "Invalid API Key provided: [redacted]" (HTTP 401)')
  })
})
