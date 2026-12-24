import { fail } from './http'
import { cardIntentMatches } from './stripe-payment-profile'
import { stripe, verifyStripeWebhook } from './services'
import { expectedStripeLivemode, requirePaymentSafety } from './payment-policy'
import { paymentStore, type PaymentStore, type WebhookReceipt } from './payment-store'
import { releaseReservation } from './checkout-safety'
import { notifyPaid } from '../routes/orders'
import { DISPUTE_EVENTS } from './disputes'
import { CONNECT_ACCOUNTS_PATH, CONNECT_STATUS_INCLUDE, connectAccountStatus, connectStatusReadable } from './connect-policy'

const canonical = (v: any): any => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v
const idOf = (v: any) => typeof v === 'string' ? v : v?.id

/** Seller plan events (lib/subscriptions.ts). Loaded lazily so the payment tests need no subscription store. */
export type SubscriptionSync = (subscriptionId: string, eventAt: Date) => Promise<'applied' | 'stale' | 'ignored'>
const defaultSubscriptionSync: SubscriptionSync = async (id, at) => (await (await import('../routes/subscriptions')).subscriptionServiceForWebhooks()).syncFromStripe(id, at)
export const SUBSCRIPTION_EVENTS = ['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'customer.subscription.paused', 'customer.subscription.resumed', 'checkout.session.completed']

/** Chargeback events (lib/disputes.ts, migration 0024). Loaded lazily, like the subscription sync. */
export type DisputeSync = (dispute: any, livemode: boolean) => Promise<'applied' | 'ignored'>
const defaultDisputeSync: DisputeSync = async (d, live) => (await import('../routes/disputes')).recordStripeDispute(d, live)

/** true (a plain platform verifier, as in tests) counts as the platform endpoint. */
type WebhookVerifier = (raw: string, signature: string | null) => Promise<'platform' | 'connect' | boolean | null>
export function createStripeWebhookProcessor(store: PaymentStore = paymentStore, verify: WebhookVerifier = verifyStripeWebhook, notify = notifyPaid, now = () => Date.now(), request = stripe, syncSubscription: SubscriptionSync = defaultSubscriptionSync, syncDispute: DisputeSync = defaultDisputeSync) {
  return async (raw: string, signature: string | null) => {
    requirePaymentSafety()
    const source = await verify(raw, signature)
    if (!source) fail(400, 'BAD_SIGNATURE', 'Invalid signature')
    // Connected-accounts endpoint: only a seller account's own events, and only account.updated is acted on.
    const viaConnect = source === 'connect'
    const event = JSON.parse(raw), obj = event.data?.object
    if (typeof event.id !== 'string' || !event.id.startsWith('evt_') || event.id.length > 255 || typeof event.type !== 'string' ||
        typeof obj?.id !== 'string' || obj.id.length > 255 || typeof event.livemode !== 'boolean') fail(400, 'INVALID_STRIPE_EVENT', 'Invalid Stripe event')
    if (event.livemode !== expectedStripeLivemode()) fail(400, 'STRIPE_MODE_MISMATCH', 'Event environment does not match payment configuration.')
    const paymentEvent = ['payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.canceled'].includes(event.type)
    if (viaConnect && (typeof event.account !== 'string' || !event.account.startsWith('acct_'))) fail(400, 'STRIPE_ACCOUNT_MISMATCH', 'Expected a connected account event.')
    if (paymentEvent && event.account != null && !viaConnect) fail(400, 'STRIPE_ACCOUNT_MISMATCH', 'Expected a platform payment event.')
    if (event.type === 'account.updated' && event.account != null && event.account !== obj.id) fail(400, 'STRIPE_ACCOUNT_MISMATCH', 'Account event identity does not match.')
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical(event))))).toString('hex')
    const receipt: WebhookReceipt = { event_id: event.id, event_type: event.type, object_id: obj.id,
      stripe_account_id: event.account || null, livemode: event.livemode, payload_sha256: hash, outcome: 'processed' }
    const paidOrder = await store.transaction(async tx => {
      if (!await tx.insertReceipt(receipt)) {
        const prior = await tx.receipt(event.id)
        if (!prior || prior.payload_sha256 !== hash) fail(409, 'STRIPE_EVENT_CONFLICT', 'Event identity requires review.')
        return null
      }
      if (viaConnect && event.type !== 'account.updated') { await tx.receiptOutcome(event.id, 'ignored'); return null }
      if (paymentEvent) {
        const orderId = obj.metadata?.order_id
        if (typeof orderId !== 'string' || !obj.id.startsWith('pi_')) fail(400, 'INVALID_STRIPE_EVENT', 'Payment identity is missing.')
        const order = await tx.lockOrder(orderId)
        if (!order) fail(503, 'PAYMENT_NOT_LINKED', 'Payment is not linked yet; retry this event.')
        if (!cardIntentMatches(obj, order)) fail(409, 'PAYMENT_EVENT_MISMATCH', 'Payment methods do not match the order policy.')
        if (!order.payment?.intentId) {
          // Checkout commits the order before it creates the PaymentIntent, then links it. If that link was lost (timeout
          // or crash), this signed, mode-checked event identifies the intent: link it only when it carries this order's
          // exact amount and currency. Everything below then applies as for a linked intent (including late-payment review).
          if (order.payment?.provider !== 'stripe' || !Number.isSafeInteger(obj.amount) || obj.amount !== order.total_cents || obj.currency !== 'usd')
            fail(503, 'PAYMENT_NOT_LINKED', 'Payment is not linked yet; retry this event.')
          order.payment = { ...order.payment, intentId: obj.id }
          await tx.payment(order.id, order.payment)
          await tx.audit('stripe', `Order ${order.id}: payment intent linked from a signed event`)
        }
        if (order.payment.provider !== 'stripe' || order.payment.intentId !== obj.id || obj.amount !== order.total_cents ||
            !Number.isSafeInteger(obj.amount) || obj.currency !== 'usd') fail(409, 'PAYMENT_EVENT_MISMATCH', 'Payment details do not match the order.')
        const payment = order.payment
        if (event.type === 'payment_intent.succeeded') {
          const chargeId = idOf(obj.latest_charge)
          if (obj.status !== 'succeeded' || obj.amount_received !== order.total_cents || typeof chargeId !== 'string' || !chargeId.startsWith('ch_'))
            fail(409, 'PAYMENT_EVENT_MISMATCH', 'Payment confirmation is incomplete.')
          if (payment.status === 'paid') {
            if (payment.chargeId !== chargeId) fail(409, 'PAYMENT_EVENT_MISMATCH', 'Charge identity requires review.')
            await tx.receiptOutcome(event.id, 'ignored'); return null
          }
          if (payment.status === 'failed' || payment.stockReleasedAt || payment.reconciliationRequired) {
            await tx.payment(order.id, { ...payment, reconciliationRequired: true, chargeId })
            await tx.audit('stripe', `Late payment for ${order.id}: inventory/payment reconciliation required`)
            return null
          }
          const vos = await tx.vendorOrders(order.id)
          if (!vos.length || vos.some(v => !['awaiting_shipment','preparing_pickup'].includes(v.status))) {
            await tx.payment(order.id, { ...payment, reconciliationRequired: true, chargeId })
            await tx.audit('stripe', `Payment ${order.id}: fulfillment state requires reconciliation`); return null
          }
          await tx.payment(order.id, { ...payment, status: 'paid', paidAt: new Date(now()).toISOString(), chargeId })
          await tx.audit('stripe', `Order ${order.id} paid`)
          return order.id as string
        }
        if (event.type === 'payment_intent.payment_failed') {
          // Failure of one payment attempt is not cancellation of the PaymentIntent.
          await tx.receiptOutcome(event.id, 'ignored'); return null
        }
        if (obj.status !== 'canceled') fail(409, 'PAYMENT_EVENT_MISMATCH', 'Cancellation is not terminal.')
        if (payment.status === 'paid' || payment.status === 'failed' || payment.stockReleasedAt) {
          await tx.receiptOutcome(event.id, 'ignored'); return null
        }
        if (payment.reconciliationRequired || payment.refundReconciliationRequired) {
          // Monitoring/manual review is a durable financial hold. A delayed cancellation cannot release it.
          await tx.audit('stripe', 'Cancellation received while payment reconciliation is required; reservation preserved')
          return null
        }
        await releaseReservation(tx, order, new Date(now()).toISOString(), 'stripe', {
          released: `Order ${order.id} canceled; inventory released`,
          unsafe: `Cancellation ${order.id}: fulfillment reconciliation required`,
        })
      } else if (event.type === 'account.updated') {
        if (!obj.id.startsWith('acct_')) fail(400, 'INVALID_STRIPE_EVENT', 'Invalid connected account')
        const account = await tx.accountByStripe(obj.id)
        if (!account) {
          if (obj.metadata?.shop_id) fail(503, 'ACCOUNT_NOT_LINKED', 'Connected account is not linked yet; retry this event.')
          await tx.receiptOutcome(event.id, 'ignored'); return null
        }
        if (obj.metadata?.shop_id != null && obj.metadata.shop_id !== account.shop_id) fail(409, 'STRIPE_ACCOUNT_MISMATCH', 'Account association requires review.')
        // A bounded read under the account row lock prevents stale/reordered snapshots
        // from re-enabling an account that Stripe has since disabled.
        // Accounts are created with Accounts v2, so the current state is read from the v2 account (recipient configuration).
        const current = await request(`${CONNECT_ACCOUNTS_PATH}/${obj.id}`, { include: [...CONNECT_STATUS_INCLUDE] }, 'GET')
        if (current?.id !== obj.id || current.object !== 'v2.core.account' || !connectStatusReadable(current)) fail(502, 'INVALID_PROVIDER_RESPONSE', 'Account state could not be verified.')
        if (current.metadata?.shop_id != null && current.metadata.shop_id !== account.shop_id) fail(409, 'STRIPE_ACCOUNT_MISMATCH', 'Account association requires review.')
        await tx.updateAccount(obj.id, connectAccountStatus(current))
      } else if (SUBSCRIPTION_EVENTS.includes(event.type)) {
        // Seller plan billing on the platform account. The subscription is re-fetched from Stripe before it is stored.
        if (event.account != null) fail(400, 'STRIPE_ACCOUNT_MISMATCH', 'Expected a platform subscription event.')
        const subscriptionId = event.type === 'checkout.session.completed' ? (obj.mode === 'subscription' ? idOf(obj.subscription) : null) : obj.id
        const created = Number.isSafeInteger(event.created) ? new Date(event.created * 1000) : new Date(now())
        const outcome = typeof subscriptionId === 'string' ? await syncSubscription(subscriptionId, created) : 'ignored'
        if (outcome !== 'applied') await tx.receiptOutcome(event.id, 'ignored')
      } else if (DISPUTE_EVENTS.includes(event.type)) {
        // A chargeback on a platform charge: record each shop order's share and hold its seller's transfers.
        if (event.account != null) fail(400, 'STRIPE_ACCOUNT_MISMATCH', 'Expected a platform dispute event.')
        if (await syncDispute(obj, event.livemode) !== 'applied') await tx.receiptOutcome(event.id, 'ignored')
      } else await tx.receiptOutcome(event.id, 'ignored')
      return null
    })
    // Receipt/business commit precedes best-effort email. A notification outbox is out of scope.
    if (paidOrder) { try { await notify(paidOrder) } catch { console.error('[payments] paid-order notification failed after commit') } }
    return { received: true }
  }
}
export const processStripeWebhook = createStripeWebhookProcessor()
