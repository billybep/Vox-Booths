// Runs lib/shippo-tracking.ts inside the API when Shippo is configured: stored webhook events every minute, and the
// reconciliation (missed webhooks, pending voids) every 15 minutes. Safe with several API instances (events are claimed
// per attempt; the 0022 functions lock the vendor order). TRACKING=off turns it off. One-off runs:
// `bun src/jobs/shippo-tracking.ts --run`.
import { processShippoEvents, reconcileShipments, createTrackingStore, type TrackingDeps } from './shippo-tracking'
import type { ShippoClient } from './shippo'

/** The real side effects of tracking: the buyer's "shipped" email and the seller transfer on delivery. */
export async function trackingDeps(sql: any, shippo: ShippoClient): Promise<TrackingDeps> {
  const [{ uid, audit }, { sendMail }, { mail }, { SqlPaymentTransaction }, transfers] = await Promise.all([
    import('./db'), import('./services'), import('./mail-templates'), import('./payment-store'), import('./transfers'),
  ])
  const log = (e: Record<string, unknown>) => console.error(JSON.stringify(e))
  return {
    store: createTrackingStore(sql), shippo, log, newId: uid, now: () => new Date(),
    async onShipped(vendorOrderId) {
      const [row] = await sql`select o.email, s.name as shop_name, vo.carrier, vo.tracking from vendor_orders vo join orders o on o.id = vo.order_id
        join shops s on s.id = vo.shop_id where vo.id = ${vendorOrderId}`
      if (row?.email) sendMail(row.email, ...mail.shipped(row.shop_name, row.carrier, row.tracking))
    },
    async onDelivered(vendorOrderId) {
      // Same path as a seller marking the order delivered (routes/seller.ts): queue under the order locks, then send.
      const queued = await sql.begin(async (tx: any) => {
        const financial = new SqlPaymentTransaction(tx)
        const [ref] = await tx`select order_id from vendor_orders where id = ${vendorOrderId}`
        if (!ref) return false
        const order = await financial.lockOrder(ref.order_id), vo = await financial.lockVendorOrder(vendorOrderId)
        if (!order || !vo || vo.status !== 'delivered') return false
        await transfers.enqueueSellerTransfer(financial, vo, order.payment)
        await audit('system', `Order ${vo.id} -> delivered (carrier tracking)`, tx)
        return order.payment?.provider === 'stripe'
      })
      if (queued) await transfers.processSellerTransfer(vendorOrderId).catch(() => log({ event: 'transfer_after_tracking_needs_reconciliation', vendorOrderId }))
    },
  }
}

export function startTrackingLoop(sql: any, shippo: ShippoClient, opts: { eventsMs?: number; reconcileMs?: number } = {}) {
  let deps: TrackingDeps | null = null, busy = false, failing = false, last = 0
  const log = (e: Record<string, unknown>) => console.error(JSON.stringify(e))
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      deps ??= await trackingDeps(sql, shippo)
      const events = await processShippoEvents(deps)
      if (events.processed || events.failed) log({ event: 'shippo_events', ...events })
      if (Date.now() - last >= (opts.reconcileMs ?? 15 * 60_000)) {
        last = Date.now()
        const r = await reconcileShipments(deps)
        if (r.tracked || r.voidsSettled || r.failed) log({ event: 'shippo_reconcile', ...r })
      }
      if (failing) log({ event: 'shippo_tracking_recovered' })
      failing = false
    } catch {
      // Logged once per outage (for example before migration 0022 is applied), not every minute.
      if (!failing) log({ event: 'shippo_tracking_run_failed' })
      failing = true
    } finally { busy = false }
  }
  const timer = setInterval(tick, opts.eventsMs ?? 60_000)
  ;(timer as any).unref?.()
  return () => clearInterval(timer)
}
