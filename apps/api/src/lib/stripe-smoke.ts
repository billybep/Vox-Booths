// Stripe sandbox smoke test (scripts/stripe-smoke.ts, docs/STRIPE_SMOKE_TEST.md). Runs the production request builders
// and transport against the Stripe TEST account before a deploy that touches Stripe: the platform account, a seller
// account (Accounts v2, the exact request the API sends), its onboarding link and status read, and a $12.34 card payment
// confirmed with Stripe's test card and refunded. It cleans up after itself (closes the account) and reports Stripe's
// own message and request id when a step fails. Test mode only: the transport refuses anything but the verified test
// configuration. It never touches the database.
import { CONNECT_ACCOUNTS_PATH, CONNECT_ACCOUNT_LINKS_PATH, CONNECT_STATUS_INCLUDE, connectAccountMatches, connectKey, connectParams, connectStatusReadable, validConnectCreation, validConnectLink } from './connect-policy'
import { CARD_PAYMENT_PROFILE, paymentIntentKey, paymentIntentParams } from './stripe-payment-profile'
import type { StripeRequestOptions } from './services'

export type SmokeRequest = (path: string, params?: Record<string, any>, method?: string, options?: StripeRequestOptions) => Promise<any>
export interface SmokeEnv { stripeTestAccountId: string; stripeTestCredentialDigest: string; apiVersion: string; webUrl: string }
export interface SmokeStep { name: string; status: 'pass' | 'fail' | 'skip' | 'warn'; detail: string }

/** Stripe's own words for a failed request, with the HTTP status and request id (lib/stripe-provider-error.ts). */
export function stripeSays(e: any): string {
  const p = e?.providerError, status = e?.httpStatus
  const where = [status ? 'HTTP ' + status : null, p?.requestId || null].filter(Boolean).join(', ')
  const what = p?.message ? `Stripe said: "${p.message}"` : `Error ${String(e?.code || e?.safeCode || e?.message || 'unknown')}`
  return what + (p?.code ? ` [${p.code}${p.param ? ' · ' + p.param : ''}]` : '') + (where ? ` (${where})` : '')
}

export async function runStripeSmoke(request: SmokeRequest, env: SmokeEnv, id: () => string = () => crypto.randomUUID()): Promise<SmokeStep[]> {
  const steps: SmokeStep[] = []
  const run = async <T>(name: string, fn: () => Promise<[T, string]>): Promise<T | null> => {
    try { const [value, detail] = await fn(); steps.push({ name, status: 'pass', detail }); return value }
    catch (e) { steps.push({ name, status: 'fail', detail: stripeSays(e) }); return null }
  }
  const skip = (name: string, why: string) => { steps.push({ name, status: 'skip', detail: why }) }
  const identity = { platformAccountId: env.stripeTestAccountId, apiVersion: env.apiVersion, credentialDigest: env.stripeTestCredentialDigest }
  const tag = id().replace(/-/g, '').slice(0, 12)

  const platform = await run('Platform account', async () => {
    const a = await request('/account', {}, 'GET', { connectIdentity: identity })
    if (a?.object !== 'account' || a.id !== env.stripeTestAccountId) throw Object.assign(new Error('mismatch'), { code: `The key belongs to ${a?.id || 'an unknown account'}, not ${env.stripeTestAccountId}` })
    return [a, `${a.settings?.dashboard?.display_name || a.business_profile?.name || 'Unnamed'} (${a.id})`]
  })

  // A seller account exactly as the API creates it (connect-onboarding.ts start), for a synthetic shop.
  const shop = { id: 'smoke_' + tag, name: 'VoxBooths smoke test', slug: 'smoke-test-' + tag }, key = connectKey(id())
  const params = connectParams(shop, { email: `smoke+${tag}@example.com` }, key, env.webUrl)
  const account = !platform ? (skip('Seller account (Accounts v2)', 'Needs the platform account.'), null) : await run('Seller account (Accounts v2)', async () => {
    if (!validConnectCreation(params, key)) throw Object.assign(new Error('invalid'), { code: 'The production request did not pass its own check' })
    const window = () => ({ databaseAt: Date.now(), monotonicAt: performance.now(), leaseExpiresAt: Date.now() + 120_000, replayExpiresAt: Date.now() + 23 * 3600_000 })
    const a = await request(CONNECT_ACCOUNTS_PATH, params, 'POST', { idempotencyKey: key, connectIdentity: identity, connectDispatch: window(), beforeConnectDispatch: async () => window() })
    if (!connectAccountMatches(a, shop.id, key)) throw Object.assign(new Error('mismatch'), { code: 'Stripe answered with an account that does not match the request' })
    return [a, a.id]
  })
  if (account) {
    await run('Onboarding link', async () => {
      const link = await request(CONNECT_ACCOUNT_LINKS_PATH, { account: account.id, use_case: { type: 'account_onboarding', account_onboarding: {
        refresh_url: env.webUrl + '/studio/payouts?refresh=1', return_url: env.webUrl + '/studio/payouts?return=1' } } }, 'POST',
      { idempotencyKey: 'vb-connect-link-' + id(), connectIdentity: identity })
      if (!validConnectLink(link, account.id, Date.now())) throw Object.assign(new Error('invalid'), { code: 'The link failed the API\'s own check' })
      return [link, 'Link created; it expires ' + String(link.expires_at)]
    })
    await run('Seller status read', async () => {
      const a = await request(CONNECT_ACCOUNTS_PATH + '/' + account.id, { include: [...CONNECT_STATUS_INCLUDE] }, 'GET', { connectIdentity: identity })
      if (a?.id !== account.id || !connectStatusReadable(a)) throw Object.assign(new Error('unreadable'), { code: 'The status answer lacks the recipient configuration' })
      return [a, 'Recipient configuration readable']
    })
  } else { skip('Onboarding link', 'Needs the seller account.'); skip('Seller status read', 'Needs the seller account.') }

  // A card payment exactly as checkout creates it (checkout-safety.ts), confirmed with Stripe's test card, then refunded.
  const order = { id: 'smoke_' + tag, email: `smoke+${tag}@example.com`, total_cents: 1234, payment: { paymentRequestProfile: CARD_PAYMENT_PROFILE } }
  const intent = !platform ? (skip('Card payment', 'Needs the platform account.'), null) : await run('Card payment', async () => {
    const pi = await request('/payment_intents', paymentIntentParams(order), 'POST', { idempotencyKey: paymentIntentKey(order.id, CARD_PAYMENT_PROFILE) })
    const done = await request('/payment_intents/' + pi.id + '/confirm', { payment_method: 'pm_card_visa' }, 'POST', { idempotencyKey: 'vb-smoke-confirm-' + id() })
    if (done?.status !== 'succeeded') throw Object.assign(new Error('status'), { code: `The payment ended as ${done?.status || 'unknown'}, not succeeded` })
    return [done, `${pi.id} succeeded ($12.34, test card)`]
  })
  if (intent) await run('Refund', async () => {
    const r = await request('/refunds', { payment_intent: intent.id, metadata: { order_id: order.id } }, 'POST', { idempotencyKey: 'vb-smoke-refund-' + id() })
    if (!['succeeded', 'pending'].includes(r?.status)) throw Object.assign(new Error('status'), { code: `The refund ended as ${r?.status || 'unknown'}` })
    return [r, `${r.id} ${r.status}`]
  })
  else skip('Refund', 'Needs the card payment.')

  // Clean-up: a leftover test account is harmless, so a failure here is a warning, not a failed run.
  if (account) {
    // Stripe closes a v2 account only when every applied configuration is named; the API applies only recipient.
    try { await request(CONNECT_ACCOUNTS_PATH + '/' + account.id + '/close', { applied_configurations: ['recipient'] }, 'POST', { idempotencyKey: 'vb-smoke-close-' + id(), connectIdentity: identity })
      steps.push({ name: 'Clean-up', status: 'pass', detail: `Closed ${account.id}` }) }
    catch (e) { steps.push({ name: 'Clean-up', status: 'warn', detail: `Close ${account.id} in Stripe › Connected accounts. ${stripeSays(e)}` }) }
  }
  return steps
}

export function smokeReport(steps: SmokeStep[]) {
  const mark = { pass: 'PASS', fail: 'FAIL', skip: 'SKIP', warn: 'WARN' } as const
  const lines = steps.map((s) => `${mark[s.status]}  ${s.name}: ${s.detail}`)
  const failed = steps.filter((s) => s.status === 'fail').length
  lines.push(failed ? `${failed} step${failed === 1 ? '' : 's'} failed: do not deploy until Stripe's message above is resolved.` : 'All Stripe steps passed.')
  return { text: lines.join('\n'), ok: failed === 0 }
}
