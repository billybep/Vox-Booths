// Apple Pay / Google Pay. Both are card wallets, so the card-only PaymentIntent (lib/stripe-payment-profile.ts) already
// accepts them; the Payment Element shows them when the browser supports them and the site's domain is registered with
// Stripe (Payment method domains). This registers a domain through the guarded Stripe wrapper (test mode only).
import type { StripeCall } from './stripe-tax'

const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/

export function walletDomain(input: string) {
  let host = String(input || '').trim().toLowerCase()
  if (/^https?:\/\//.test(host)) { try { host = new URL(host).hostname } catch { host = '' } }
  if (!HOST.test(host) || host === 'localhost') throw new Error('Give a public domain such as shop.example.com')
  return host
}

/** Registers (or finds) the domain and reports whether Apple Pay and Google Pay are active on it. */
export async function registerWalletDomain(input: string, stripe: StripeCall) {
  const domain = walletDomain(input)
  const existing = await stripe('/payment_method_domains', { domain_name: domain, limit: 1 }, 'GET')
  const found = Array.isArray(existing?.data) ? existing.data.find((d: any) => d?.domain_name === domain) : null
  const d = found ?? await stripe('/payment_method_domains', { domain_name: domain, enabled: true }, 'POST', { idempotencyKey: `vbx-wallet-domain:${domain}` })
  return { id: String(d?.id || ''), domain, applePay: d?.apple_pay?.status ?? 'unknown', googlePay: d?.google_pay?.status ?? 'unknown', created: !found }
}
