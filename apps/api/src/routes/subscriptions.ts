// My Shop Dashboard › Plan: Starter (free) or Premium Booth ($19.99 a month). lib/subscriptions.ts holds the rules.
// Every route acts on the signed-in seller's own shop. Before migration 0023 reads answer Starter and writes 503
// FEATURE_UNAVAILABLE. Without Stripe and STRIPE_PREMIUM_PRICE_ID, `available` is false and checkout answers 503.
import { Router, type Ctx } from '../lib/http'
import { read, write } from './shipping'
import { subscriptionDto, type SubscriptionService } from '../lib/subscriptions'

export interface SubscriptionRouteDeps {
  service: SubscriptionService
  requireSellerShop(ctx: Ctx, access: 'read' | 'shop'): Promise<{ shop: { id: string; name: string }; user: { id: string; email: string } }>
  audit(actor: string, action: string): Promise<void>
}

let cached: Promise<SubscriptionRouteDeps> | null = null
const realDeps = (): Promise<SubscriptionRouteDeps> => (cached ??= (async () => {
  const [{ sql, audit }, auth, subs, services, { env }] = await Promise.all([import('../lib/db'), import('../lib/auth'), import('../lib/subscriptions'), import('../lib/services'), import('../lib/env')])
  const service = subs.subscriptionService({
    store: subs.createSubscriptionStore(sql as any),
    stripe: (path, params, method, options) => services.stripe(path, params, method, options),
    priceId: subs.readPremiumPriceId(),
    stripeReady: () => services.stripeEnabled() && env.paymentSafetyEnabled === true,
    webUrl: env.webUrl,
  })
  return {
    service,
    async requireSellerShop(ctx, access) { const { shop, user } = await auth.requireSeller(ctx, access as any); return { shop: shop as any, user: user as any } },
    audit: async (actor, action) => { await audit(actor, action) },
  }
})())

/** The service used by the Stripe webhook (lib/stripe-webhooks.ts); null before the routes are first used is fine. */
export const subscriptionServiceForWebhooks = async () => (await realDeps()).service

export function subscriptionRoutes(r: Router, injected?: SubscriptionRouteDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())

  r.get('/api/seller/subscription', async (ctx) => {
    const d = await deps(), { shop } = await d.requireSellerShop(ctx, 'read')
    return read(() => d.service.status(shop.id), subscriptionDto(null, false))
  })

  // "Stay on Starter": records the choice so the launch checklist step is done. Free; no Stripe call.
  r.post('/api/seller/subscription/starter', async (ctx) => {
    const d = await deps(), { shop, user } = await d.requireSellerShop(ctx, 'shop')
    const out = await write(() => d.service.chooseStarter(shop.id))
    await d.audit(user.email, `Shop ${shop.id}: stays on Starter Booth`)
    return out
  })

  r.post('/api/seller/subscription/checkout', async (ctx) => {
    const d = await deps(), { shop, user } = await d.requireSellerShop(ctx, 'shop')
    const out = await write(() => d.service.checkout(shop, user))
    await d.audit(user.email, `Shop ${shop.id}: started Premium Booth checkout`)
    return out
  })

  // Billing (card, invoices, cancel) stays reachable for a suspended shop, so a seller can always stop paying.
  r.post('/api/seller/subscription/portal', async (ctx) => {
    const d = await deps(), { shop } = await d.requireSellerShop(ctx, 'read')
    return write(() => d.service.portal(shop.id))
  })
}
