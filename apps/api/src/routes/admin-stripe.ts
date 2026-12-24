// GET /api/admin/stripe/status (settings:manage): is VoxBooths on the right Stripe account, in test mode, and ready?
// Never returns a key. Live checks (GET only) run only when the test configuration is verified and payments are on.
// GET /api/admin/stripe/connect-reviews (settings:manage): seller payout setups that stopped and need a person, with what
// Stripe said and its request id (lib/connect-reviews.ts). Read only; Stripe is not contacted.
// POST /api/admin/stripe/connect-reviews/:shopId/clear (settings:manage): clears a setup that Stripe refused, after
// checking Stripe (lib/connect-onboarding.ts clear, migration 0026). Body { reason? } up to 300 characters.
import { Router, fail, invalid } from '../lib/http'
import { configChecks, liveChecks, type StripeStatusEnv } from '../lib/stripe-status'
import type { StripeCall } from '../lib/stripe-tax'
import type { ConnectReviewList } from '../lib/connect-reviews'

export interface AdminStripeDeps { env: () => StripeStatusEnv; verified: () => boolean; stripe: StripeCall; authorize(ctx: any): Promise<unknown>; connectReviews?: () => Promise<ConnectReviewList>
  clearConnect?: (shopId: string, admin: { id: string }, reason: string | null) => Promise<{ shopId: string; cleared: true }> }
let cached: Promise<AdminStripeDeps> | null = null
const realDeps = (): Promise<AdminStripeDeps> => (cached ??= (async () => {
  const [{ env }, { requirePermission }, { stripe }, { assertStripeTestConfig }, { readStripeTaxFlag }, { listConnectReviews }, { clearConnectSetup }] = await Promise.all([
    import('../lib/env'), import('../lib/auth'), import('../lib/services'), import('../lib/stripe-test-config'), import('../lib/stripe-tax'), import('../lib/connect-reviews'),
    import('../lib/connect-onboarding')])
  return {
    env: () => ({ stripeSecretKey: env.stripeSecretKey || '', stripeWebhookSecret: env.stripeWebhookSecret || '', stripeConnectWebhookSecret: env.stripeConnectWebhookSecret || '', stripeTestPublishableKey: env.stripeTestPublishableKey || '',
      stripeTestAccountId: env.stripeTestAccountId || '', stripeTestCredentialDigest: env.stripeTestCredentialDigest || '', paymentSafetyEnabled: env.paymentSafetyEnabled === true,
      premiumPriceId: (process.env.STRIPE_PREMIUM_PRICE_ID || '').trim(), taxEnabled: readStripeTaxFlag() }),
    verified: () => { try { assertStripeTestConfig(env as any); return true } catch { return false } },
    stripe: stripe as any,
    authorize: (ctx) => requirePermission(ctx, 'settings:manage'),
    connectReviews: () => listConnectReviews(),
    clearConnect: (shopId, admin, reason) => clearConnectSetup(shopId, admin, reason),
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
    return d.connectReviews ? await d.connectReviews() : { available: false, errorDetails: false, clearAvailable: false, reviews: [] }
  })
  r.post('/api/admin/stripe/connect-reviews/:shopId/clear', async (ctx) => {
    const d = injected ?? await realDeps()
    const admin: any = await d.authorize(ctx)
    const raw = ctx.body?.reason, reason = typeof raw === 'string' ? raw.trim() : ''
    if (raw != null && typeof raw !== 'string') invalid([{ field: 'reason', message: 'Write the reason as text' }])
    if ([...reason].length > 300) invalid([{ field: 'reason', message: 'Keep the reason under 300 characters' }])
    if (/[\u0000-\u001f\u007f]/.test(reason.replace(/[\n\t]/g, ' '))) invalid([{ field: 'reason', message: 'Remove special characters from the reason' }])
    const shopId = String(ctx.params.shopId || '')
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(shopId)) invalid([{ field: 'shopId', message: 'Unknown shop' }])
    if (!d.clearConnect) return fail(503, 'CONNECT_CLEAR_SCHEMA_REQUIRED', 'Clearing a payout setup is not available.')
    return await d.clearConnect(shopId, { id: String(admin?.id ?? '') }, reason || null)
  })
}
