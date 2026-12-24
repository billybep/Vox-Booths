// GET /api/admin/stripe/status (settings:manage): is VoxBooths on the right Stripe account, in test mode, and ready?
// Never returns a key. Live checks (GET only) run only when the test configuration is verified and payments are on.
// GET /api/admin/stripe/connect-reviews (settings:manage): seller payout setups that stopped and need a person, with what
// Stripe said and its request id (lib/connect-reviews.ts). Read only; Stripe is not contacted.
import { Router } from '../lib/http'
import { configChecks, liveChecks, type StripeStatusEnv } from '../lib/stripe-status'
import type { StripeCall } from '../lib/stripe-tax'
import type { ConnectReviewList } from '../lib/connect-reviews'

export interface AdminStripeDeps { env: () => StripeStatusEnv; verified: () => boolean; stripe: StripeCall; authorize(ctx: any): Promise<unknown>; connectReviews?: () => Promise<ConnectReviewList> }
let cached: Promise<AdminStripeDeps> | null = null
const realDeps = (): Promise<AdminStripeDeps> => (cached ??= (async () => {
  const [{ env }, { requirePermission }, { stripe }, { assertStripeTestConfig }, { readStripeTaxFlag }, { listConnectReviews }] = await Promise.all([
    import('../lib/env'), import('../lib/auth'), import('../lib/services'), import('../lib/stripe-test-config'), import('../lib/stripe-tax'), import('../lib/connect-reviews')])
  return {
    env: () => ({ stripeSecretKey: env.stripeSecretKey || '', stripeWebhookSecret: env.stripeWebhookSecret || '', stripeConnectWebhookSecret: env.stripeConnectWebhookSecret || '', stripeTestPublishableKey: env.stripeTestPublishableKey || '',
      stripeTestAccountId: env.stripeTestAccountId || '', stripeTestCredentialDigest: env.stripeTestCredentialDigest || '', paymentSafetyEnabled: env.paymentSafetyEnabled === true,
      premiumPriceId: (process.env.STRIPE_PREMIUM_PRICE_ID || '').trim(), taxEnabled: readStripeTaxFlag() }),
    verified: () => { try { assertStripeTestConfig(env as any); return true } catch { return false } },
    stripe: stripe as any,
    authorize: (ctx) => requirePermission(ctx, 'settings:manage'),
    connectReviews: () => listConnectReviews(),
  }
})())

export function adminStripeRoutes(r: Router, injected?: AdminStripeDeps) {
  r.get('/api/admin/stripe/status', async (ctx) => {
    const d = injected ?? await realDeps()
    await d.authorize(ctx)
    const e = d.env(), verified = d.verified()
    const checks = configChecks(e, verified)
    const canAsk = verified && e.paymentSafetyEnabled
    const live = canAsk ? await liveChecks(e, d.stripe) : { accountName: null, checks: [] }
    const all = [...checks, ...live.checks]
    return { mode: checks[0]!.ok ? 'test' : 'not_ready', accountId: e.stripeTestAccountId || null, accountName: live.accountName, checkedWithStripe: canAsk,
      ready: all.filter((c) => ['secretKey', 'publishableKey', 'webhookSecret', 'accountId', 'configVerified', 'paymentSafety', 'account', 'connect'].includes(c.key)).every((c) => c.ok) && canAsk,
      checks: all }
  })
  r.get('/api/admin/stripe/connect-reviews', async (ctx) => {
    const d = injected ?? await realDeps()
    await d.authorize(ctx)
    return d.connectReviews ? await d.connectReviews() : { available: false, errorDetails: false, reviews: [] }
  })
}
