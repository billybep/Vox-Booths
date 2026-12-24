// Marketplace Admin › Stripe check. Answers "is this the right Stripe, and is it ready?" without ever returning a secret:
// only key kinds (test/live/missing), the account id and name Stripe reports, and readiness of each feature.
import type { StripeCall } from './stripe-tax'

export type Check = { key: string; label: string; ok: boolean; detail: string }
export interface StripeStatusEnv {
  stripeSecretKey: string; stripeWebhookSecret: string; stripeConnectWebhookSecret?: string; stripeTestPublishableKey: string; stripeTestAccountId: string
  stripeTestCredentialDigest: string; paymentSafetyEnabled: boolean; premiumPriceId: string; taxEnabled: boolean
}

export const keyKind = (v: string, test: string, live: string) => !v ? 'missing' : v.startsWith(test) ? 'test' : v.startsWith(live) ? 'live' : 'invalid'

/** Checks that need no network. */
export function configChecks(e: StripeStatusEnv, configVerified: boolean): Check[] {
  const sk = keyKind(e.stripeSecretKey, 'sk_test_', 'sk_live_'), rk = keyKind(e.stripeSecretKey, 'rk_test_', 'rk_live_')
  const secret = sk !== 'invalid' ? sk : rk
  const pk = keyKind(e.stripeTestPublishableKey, 'pk_test_', 'pk_live_')
  return [
    { key: 'secretKey', label: 'Secret key (Railway)', ok: secret === 'test', detail: { test: 'Test mode key.', live: 'LIVE key: VoxBooths refuses it. Use the test key.', missing: 'Not set.', invalid: 'Not a Stripe secret key.' }[secret]! },
    { key: 'publishableKey', label: 'Publishable key', ok: pk === 'test', detail: { test: 'Test mode key.', live: 'LIVE key: use the pk_test_ key.', missing: 'Not set.', invalid: 'Not a Stripe publishable key.' }[pk]! },
    { key: 'webhookSecret', label: 'Webhook signing secret', ok: /^whsec_/.test(e.stripeWebhookSecret), detail: e.stripeWebhookSecret ? (/^whsec_/.test(e.stripeWebhookSecret) ? 'Set.' : 'Not a whsec_ value.') : 'Not set.' },
    { key: 'connectWebhookSecret', label: 'Connected accounts webhook secret', ok: /^whsec_/.test(e.stripeConnectWebhookSecret || ''), detail: e.stripeConnectWebhookSecret ? (/^whsec_/.test(e.stripeConnectWebhookSecret) ? 'Set.' : 'Not a whsec_ value.') : 'Not set: seller payout status will not update after Stripe onboarding.' },
    { key: 'accountId', label: 'Expected account id', ok: /^acct_[A-Za-z0-9]+$/.test(e.stripeTestAccountId), detail: e.stripeTestAccountId || 'Not set.' },
    { key: 'configVerified', label: 'Test configuration verified', ok: configVerified, detail: configVerified ? 'Keys match the pinned digest.' : 'STRIPE_TEST_CREDENTIAL_DIGEST does not match the keys.' },
    { key: 'paymentSafety', label: 'Payments switched on', ok: e.paymentSafetyEnabled, detail: e.paymentSafetyEnabled ? 'PAYMENT_SAFETY_ENABLED=true.' : 'PAYMENT_SAFETY_ENABLED is off.' },
  ]
}

const safe = async <T>(f: () => Promise<T>): Promise<T | null> => { try { return await f() } catch { return null } }

/** Asks Stripe about the account behind the key. Every call is a GET; nothing is created. */
export async function liveChecks(e: StripeStatusEnv, stripe: StripeCall) {
  const acct = await safe(() => stripe('/account', {}, 'GET'))
  const name = acct?.settings?.dashboard?.display_name || acct?.business_profile?.name || null
  const checks: Check[] = [
    { key: 'account', label: 'Stripe account', ok: !!acct && acct.id === e.stripeTestAccountId,
      detail: !acct ? 'Stripe did not answer.' : acct.id === e.stripeTestAccountId ? `${name || 'Unnamed account'} (${acct.id})` : `The key belongs to ${acct.id}, not ${e.stripeTestAccountId || 'the expected account'}.` },
  ]
  // Seller accounts use Accounts v2, so Connect is checked on the v2 list.
  const connect = await safe(() => stripe('/v2/core/accounts', { limit: 1 }, 'GET'))
  checks.push({ key: 'connect', label: 'Connect (seller payouts)', ok: !!connect, detail: connect ? 'Connect is available.' : 'Connect is not enabled on this account.' })
  if (e.premiumPriceId) {
    const p = await safe(() => stripe('/prices/' + encodeURIComponent(e.premiumPriceId), {}, 'GET'))
    const good = p && p.currency === 'usd' && p.unit_amount === 1999 && p.recurring?.interval === 'month' && p.recurring?.interval_count === 1 && p.active
    checks.push({ key: 'premiumPrice', label: 'Premium Booth price', ok: !!good, detail: !p ? 'Price not found in this account.' : good ? '$19.99 / month.' : 'Price must be USD 19.99, monthly, active.' })
  } else checks.push({ key: 'premiumPrice', label: 'Premium Booth price', ok: false, detail: 'STRIPE_PREMIUM_PRICE_ID is not set (plan off).' })
  if (e.taxEnabled) {
    const t = await safe(() => stripe('/tax/settings', {}, 'GET'))
    checks.push({ key: 'tax', label: 'Stripe Tax', ok: t?.status === 'active', detail: !t ? 'Stripe Tax is not set up.' : t.status === 'active' ? 'Active.' : 'Pending: add the origin address in Stripe Tax settings.' })
  } else checks.push({ key: 'tax', label: 'Stripe Tax', ok: false, detail: 'Off (STRIPE_TAX_ENABLED). State rates are used.' })
  const d = await safe(() => stripe('/payment_method_domains', { limit: 20 }, 'GET'))
  const domains = Array.isArray(d?.data) ? d.data.filter((x: any) => x?.apple_pay?.status === 'active' || x?.google_pay?.status === 'active').map((x: any) => String(x.domain_name)) : []
  checks.push({ key: 'wallets', label: 'Apple Pay / Google Pay domains', ok: domains.length > 0, detail: domains.length ? domains.join(', ') : 'No domain registered (bun run stripe:wallet-domain <domain>).' })
  return { accountName: name as string | null, checks }
}
