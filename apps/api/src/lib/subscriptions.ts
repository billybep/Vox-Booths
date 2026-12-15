// Seller plans: Starter (free) and Premium Booth ($19.99 a month, brief §3), billed with Stripe Billing on the platform
// account (migration 0023). Stripe Checkout collects the card; the Customer Portal handles card changes and
// cancellation. The webhook (lib/stripe-webhooks.ts) re-fetches each subscription from Stripe before storing it, so a
// forged or replayed body never changes a plan.
//
// Off unless Stripe is configured (the same test-mode guard as checkout: lib/services.ts stripe()) AND
// STRIPE_PREMIUM_PRICE_ID names a Price of exactly $19.99 USD per month. Without them every shop is on Starter.
// Money (rule 1, 2): the price is integer cents, read from Stripe and compared with SELLER_PLANS; never from the client.
import { PREMIUM_ACTIVE_STATUSES, SELLER_PLANS } from '@voxbazaar/shared'
import { fail } from './http'

export const SUBSCRIPTION_STATUSES = ['none', 'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'unpaid', 'canceled', 'paused'] as const
export type SubscriptionStatus = typeof SUBSCRIPTION_STATUSES[number]

export interface SubscriptionRow {
  shop_id: string; plan: 'starter' | 'premium'; starter_chosen_at: Date | string | null
  stripe_customer_id: string | null; stripe_subscription_id: string | null; status: SubscriptionStatus
  price_cents: number | null; current_period_end: Date | string | null; cancel_at_period_end: boolean
  livemode: boolean; last_event_at: Date | string | null
}

export interface SubscriptionStore {
  get(shopId: string): Promise<SubscriptionRow | null>
  byCustomer(customerId: string): Promise<SubscriptionRow | null>
  chooseStarter(shopId: string): Promise<void>
  /** Records the shop's Stripe customer once (first writer wins); returns the stored customer id. */
  linkCustomer(shopId: string, customerId: string): Promise<string>
  /** Applies a Stripe subscription snapshot under the row lock. Returns false when the snapshot is older than the stored one. */
  apply(shopId: string, s: StripeSubscriptionSnapshot): Promise<boolean>
}

export interface StripeSubscriptionSnapshot {
  subscriptionId: string; customerId: string; status: Exclude<SubscriptionStatus, 'none'>; priceCents: number
  currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; livemode: boolean; eventAt: Date
}

export type StripeRequest = (path: string, params?: Record<string, any>, method?: string, options?: { idempotencyKey?: string }) => Promise<any>

export const isPremium = (row: Pick<SubscriptionRow, 'status'> | null | undefined) =>
  !!row && (PREMIUM_ACTIVE_STATUSES as readonly string[]).includes(row.status)

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null)

/** GET /api/seller/subscription. `plan` is what the shop has now; `choice` whether the seller picked one yet. */
export function subscriptionDto(row: SubscriptionRow | null, available: boolean) {
  const premium = isPremium(row)
  return {
    available,
    plan: premium ? 'premium' as const : 'starter' as const,
    chosen: premium || !!row?.starter_chosen_at || (!!row?.stripe_subscription_id && row.status !== 'incomplete_expired'),
    status: row?.status ?? 'none',
    priceCents: SELLER_PLANS.premium.priceCents,
    interval: SELLER_PLANS.premium.interval,
    currentPeriodEnd: iso(row?.current_period_end),
    cancelAtPeriodEnd: !!row?.cancel_at_period_end,
    canManage: !!row?.stripe_customer_id,
  }
}

/** STRIPE_PREMIUM_PRICE_ID, or null when unset. A malformed value is a configuration error, refused at start-up. */
export function readPremiumPriceId(env: Record<string, string | undefined> = process.env): string | null {
  const v = (env.STRIPE_PREMIUM_PRICE_ID ?? '').trim()
  if (!v) return null
  if (!/^price_[A-Za-z0-9]{1,250}$/.test(v)) throw new Error('STRIPE_PREMIUM_PRICE_ID must look like price_…')
  return v
}

/** The Stripe Price must be exactly the published plan: USD, 1999 cents, monthly, active, a licensed (per-seat) price. */
export function priceMatchesPlan(p: any) {
  return p?.object === 'price' && p.active === true && p.currency === 'usd' && p.unit_amount === SELLER_PLANS.premium.priceCents &&
    p.type === 'recurring' && p.recurring?.interval === 'month' && (p.recurring?.interval_count ?? 1) === 1 && (p.recurring?.usage_type ?? 'licensed') === 'licensed'
}

const idOf = (v: any) => (typeof v === 'string' ? v : v?.id)
/**
 * Reads the fields VoxBooths keeps from a Stripe subscription, or null when it isn't a Premium subscription in the
 * expected shape (wrong price, several items, unknown status). The period end sits on the item in current API versions.
 */
export function snapshotOf(sub: any, priceId: string, eventAt: Date): StripeSubscriptionSnapshot | null {
  if (sub?.object !== 'subscription' || typeof sub.id !== 'string' || !/^sub_[A-Za-z0-9]+$/.test(sub.id)) return null
  const customerId = idOf(sub.customer)
  const items = sub.items?.data
  if (typeof customerId !== 'string' || !/^cus_[A-Za-z0-9]+$/.test(customerId) || !Array.isArray(items) || items.length !== 1) return null
  const item = items[0], price = item?.price
  if (idOf(price) !== priceId || (item.quantity ?? 1) !== 1 || !priceMatchesPlan(price)) return null
  if (!(SUBSCRIPTION_STATUSES as readonly string[]).includes(sub.status) || sub.status === 'none') return null
  const end = item.current_period_end ?? sub.current_period_end
  return {
    subscriptionId: sub.id, customerId, status: sub.status, priceCents: price.unit_amount,
    currentPeriodEnd: Number.isSafeInteger(end) ? new Date(end * 1000) : null, cancelAtPeriodEnd: sub.cancel_at_period_end === true,
    livemode: sub.livemode === true, eventAt,
  }
}

export interface SubscriptionServiceDeps {
  store: SubscriptionStore
  stripe: StripeRequest
  priceId: string | null
  /** False when Stripe isn't configured (lib/services.ts stripeEnabled() and payment safety). */
  stripeReady(): boolean
  webUrl: string
}

export function subscriptionService(d: SubscriptionServiceDeps) {
  const available = () => !!d.priceId && d.stripeReady()
  const requireAvailable = () => { if (!available()) fail(503, 'SUBSCRIPTIONS_UNAVAILABLE', 'Premium Booth isn’t available yet.') }

  async function verifiedPrice() {
    const price = await d.stripe(`/prices/${d.priceId}`, {}, 'GET')
    if (price?.id !== d.priceId || !priceMatchesPlan(price)) fail(503, 'SUBSCRIPTION_PRICE_MISMATCH', 'Premium Booth isn’t available right now.')
  }

  return {
    available,
    async status(shopId: string) { return subscriptionDto(await d.store.get(shopId), available()) },

    async chooseStarter(shopId: string) {
      const row = await d.store.get(shopId)
      if (isPremium(row)) fail(409, 'SUBSCRIPTION_ACTIVE', 'Your Premium Booth plan is active. Cancel it in billing to move to Starter.')
      await d.store.chooseStarter(shopId)
      return subscriptionDto(await d.store.get(shopId), available())
    },

    /** Starts a Stripe Checkout session for Premium; the browser goes to the returned URL. */
    async checkout(shop: { id: string; name: string }, owner: { id: string; email: string }) {
      requireAvailable()
      const row = await d.store.get(shop.id)
      if (isPremium(row) || row?.status === 'incomplete' || row?.status === 'unpaid' || row?.status === 'paused')
        fail(409, 'SUBSCRIPTION_EXISTS', 'This shop already has a Premium Booth subscription. Manage it in billing.')
      await verifiedPrice()
      let customerId = row?.stripe_customer_id ?? null
      if (!customerId) {
        // One customer per shop: the idempotency key makes a retried or doubled request return the same customer.
        const c = await d.stripe('/customers', { email: owner.email, name: shop.name, metadata: { shop_id: shop.id, owner_id: owner.id } }, 'POST',
          { idempotencyKey: `vbx-sub-customer:${shop.id}` })
        if (typeof c?.id !== 'string' || !/^cus_[A-Za-z0-9]+$/.test(c.id)) fail(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider request could not be confirmed.')
        customerId = await d.store.linkCustomer(shop.id, c.id)
      }
      const session = await d.stripe('/checkout/sessions', {
        mode: 'subscription', customer: customerId, client_reference_id: shop.id,
        line_items: { 0: { price: d.priceId, quantity: 1 } },
        subscription_data: { metadata: { shop_id: shop.id } }, metadata: { shop_id: shop.id },
        success_url: `${d.webUrl}/studio/plan?checkout=success`, cancel_url: `${d.webUrl}/studio/plan?checkout=cancelled`,
      }, 'POST')
      if (typeof session?.url !== 'string' || !session.url.startsWith('https://')) fail(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider request could not be confirmed.')
      return { url: session.url as string }
    },

    /** Stripe's Customer Portal: change card, see invoices, cancel. */
    async portal(shopId: string) {
      requireAvailable()
      const row = await d.store.get(shopId)
      if (!row?.stripe_customer_id) fail(409, 'NO_BILLING_ACCOUNT', 'There is no billing account for this shop yet.')
      const session = await d.stripe('/billing_portal/sessions', { customer: row!.stripe_customer_id, return_url: `${d.webUrl}/studio/plan` }, 'POST')
      if (typeof session?.url !== 'string' || !session.url.startsWith('https://')) fail(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider request could not be confirmed.')
      return { url: session.url as string }
    },

    /**
     * A signed subscription event (customer.subscription.* or checkout.session.completed in subscription mode): re-fetch
     * the subscription and store it. Returns what happened, for the webhook receipt.
     */
    async syncFromStripe(subscriptionId: string, eventAt: Date): Promise<'applied' | 'stale' | 'ignored'> {
      if (!d.priceId || !/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) return 'ignored'
      const sub = await d.stripe(`/subscriptions/${subscriptionId}`, { expand: { 0: 'items.data.price' } }, 'GET')
      const snap = snapshotOf(sub, d.priceId, eventAt)
      if (!snap) return 'ignored'
      const row = await d.store.byCustomer(snap.customerId)
      const shopId = row?.shop_id ?? null
      // The customer was created by this API for one shop; metadata must agree with it.
      if (!shopId) fail(503, 'SUBSCRIPTION_NOT_LINKED', 'The subscription’s customer is not linked yet; retry this event.')
      if (sub.metadata?.shop_id != null && sub.metadata.shop_id !== shopId) fail(409, 'SUBSCRIPTION_SHOP_MISMATCH', 'Subscription association requires review.')
      return (await d.store.apply(shopId!, snap)) ? 'applied' : 'stale'
    },
  }
}
export type SubscriptionService = ReturnType<typeof subscriptionService>

/** SQL store (vb_app; 0023 grants). */
export function createSubscriptionStore(sql: any): SubscriptionStore {
  return {
    async get(shopId) { const [r] = await sql`select * from shop_subscriptions where shop_id = ${shopId}`; return r ?? null },
    async byCustomer(id) { const [r] = await sql`select * from shop_subscriptions where stripe_customer_id = ${id}`; return r ?? null },
    async chooseStarter(shopId) {
      await sql`insert into shop_subscriptions (shop_id, plan, starter_chosen_at) values (${shopId}, 'starter', now())
        on conflict (shop_id) do update set starter_chosen_at = coalesce(shop_subscriptions.starter_chosen_at, now())`
    },
    async linkCustomer(shopId, customerId) {
      await sql`insert into shop_subscriptions (shop_id, plan, stripe_customer_id) values (${shopId}, 'starter', ${customerId})
        on conflict (shop_id) do update set stripe_customer_id = coalesce(shop_subscriptions.stripe_customer_id, excluded.stripe_customer_id)`
      const [r] = await sql`select stripe_customer_id from shop_subscriptions where shop_id = ${shopId}`
      return r.stripe_customer_id
    },
    async apply(shopId, s) {
      return await sql.begin(async (tx: any) => {
        const [r] = await tx`select * from shop_subscriptions where shop_id = ${shopId} for update`
        if (!r) return false
        if (r.last_event_at && new Date(r.last_event_at) > s.eventAt) return false
        // A different, older subscription must not replace a live one (for example a late event for a cancelled sub).
        if (r.stripe_subscription_id && r.stripe_subscription_id !== s.subscriptionId && isPremium(r) && !(PREMIUM_ACTIVE_STATUSES as readonly string[]).includes(s.status)) return false
        const premium = (PREMIUM_ACTIVE_STATUSES as readonly string[]).includes(s.status)
        await tx`update shop_subscriptions set plan = ${premium ? 'premium' : 'starter'}, stripe_subscription_id = ${s.subscriptionId}, status = ${s.status},
          price_cents = ${s.priceCents}, current_period_end = ${s.currentPeriodEnd}, cancel_at_period_end = ${s.cancelAtPeriodEnd},
          livemode = ${s.livemode}, last_event_at = ${s.eventAt} where shop_id = ${shopId}`
        return true
      })
    },
  }
}
