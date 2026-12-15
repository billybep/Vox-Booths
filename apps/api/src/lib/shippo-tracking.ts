// Shipment tracking with Shippo (migration 0022; docs/SHIPPO_INTEGRATION_PLAN.md §5).
//
// 1. The webhook (routes/shippo-webhook.ts) checks the URL token, stores a row in shippo_webhook_events (event type and
//    object id only: no payload, since payloads hold addresses) and answers at once.
// 2. processShippoEvents re-fetches each object from Shippo by id and applies it: tracking moves the shipment (and the
//    vendor order: first movement ships it, delivered delivers it and queues the seller transfer through the existing
//    path); a transaction event settles a pending label void.
// 3. reconcileShipments covers missed webhooks: labels without a recent tracking check are tracked again, and voids
//    still waiting are asked about again.
//
// Nothing here trusts the webhook body for a status: statuses always come from Shippo's API.
import { createHash } from 'node:crypto'
import { ShippoError, type ShippoClient, type TrackingStatus } from './shippo'
import type { ShipmentRow } from './shipping-store'

export const MAX_EVENT_ATTEMPTS = 5
export const TRACKING_RECHECK_MS = 6 * 3600_000
export const TRACKING_MAX_AGE_DAYS = 60

export interface WebhookEventRow { id: string; event_type: string; object_id: string; status: string; attempts: number }
export interface TrackingStore {
  insertEvent(e: { id: string; dedupe_key: string; event_type: string; object_id: string; authenticated_by: 'url_token' }): Promise<boolean>
  dueEvents(limit: number): Promise<WebhookEventRow[]>
  /** Claims an event for one attempt (attempts + 1) unless another worker already did; false when lost. */
  claimEvent(id: string, attempts: number): Promise<boolean>
  finishEvent(id: string, status: 'processed' | 'ignored' | 'failed', outcome: string): Promise<void>
  shipmentsByTracking(carrier: string, trackingNumber: string): Promise<ShipmentRow[]>
  shipmentByTransaction(transactionId: string): Promise<ShipmentRow | null>
  /** Labels in motion with no tracking check since `before` and bought after `since`. */
  dueForTracking(before: Date, since: Date, limit: number): Promise<ShipmentRow[]>
  pendingVoids(limit: number): Promise<ShipmentRow[]>
  /** apply_tracking_status (0022). Returns the vendor order's status before and after. */
  applyTracking(shipmentId: string, status: 'in_transit' | 'delivered' | 'returned' | 'failure', carrierStatus: string, source: 'webhook' | 'reconcile'): Promise<{ before: string; after: string }>
  settleVoid(shipmentId: string, refunded: boolean, source: 'webhook' | 'reconcile'): Promise<string>
  touchTracking(shipmentId: string): Promise<void>
}
export interface TrackingDeps {
  store: TrackingStore
  shippo: ShippoClient
  /** The vendor order moved to shipped by tracking: email the buyer. */
  onShipped(vendorOrderId: string): Promise<void>
  /** The vendor order moved to delivered by tracking: queue and send the seller transfer (lib/transfers.ts). */
  onDelivered(vendorOrderId: string): Promise<void>
  log(entry: Record<string, unknown>): void
  newId(prefix: string): string
  now(): Date
}

const TRACK: Partial<Record<TrackingStatus, 'in_transit' | 'delivered' | 'returned' | 'failure'>> = { transit: 'in_transit', delivered: 'delivered', returned: 'returned', failure: 'failure' }
/** Shippo carrier tokens are lower-case provider names (usps, ups, fedex). */
export const carrierToken = (carrier: string) => carrier.trim().toLowerCase().replace(/[^a-z_]/g, '')

/**
 * What a Shippo webhook body points at, or null for events we don't use. Track events point at carrier:tracking
 * number, transaction events at the transaction id. The body is used only to find the object, never for its status.
 */
export function webhookTarget(body: any): { eventType: string; objectId: string; dedupeKey: string } | null {
  const event = typeof body?.event === 'string' ? body.event : ''
  const d = body?.data ?? {}
  let objectId = ''
  if (event === 'track_updated') {
    const carrier = carrierToken(String(d.carrier ?? '')), tn = String(d.tracking_number ?? '')
    if (!/^[a-z_]{2,32}$/.test(carrier) || !/^[A-Za-z0-9-]{4,64}$/.test(tn)) return null
    objectId = `${carrier}:${tn}`
  } else if (event === 'transaction_updated' || event === 'transaction_created') {
    const id = String(d.object_id ?? '')
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null
    objectId = id
  } else return null
  // One event per object and reported state, so Shippo's retries of the same delivery are stored once.
  const state = JSON.stringify([event, objectId, String(d.tracking_status?.status ?? d.status ?? ''), String(d.tracking_status?.status_date ?? d.object_updated ?? '')])
  return { eventType: event, objectId, dedupeKey: createHash('sha256').update(state).digest('hex') }
}

async function track(deps: TrackingDeps, s: ShipmentRow, source: 'webhook' | 'reconcile') {
  const t = await deps.shippo.track(carrierToken(s.carrier), s.tracking_number)
  const next = TRACK[t.status]
  if (!next) { await deps.store.touchTracking(s.id); return 'no_movement' }
  const { before, after } = await deps.store.applyTracking(s.id, next, t.status, source)
  if (before !== after && after === 'shipped') await deps.onShipped(s.vendor_order_id)
  if (before !== after && after === 'delivered') {
    if (before === 'awaiting_shipment') await deps.onShipped(s.vendor_order_id)
    await deps.onDelivered(s.vendor_order_id)
  }
  return next
}

/** Asks Shippo how a pending void ended and settles it. */
async function settleVoid(deps: TrackingDeps, s: ShipmentRow, source: 'webhook' | 'reconcile') {
  const label = await deps.shippo.label(s.shippo_transaction_id)
  if (label.status === 'refunded') return deps.store.settleVoid(s.id, true, source)
  if (label.status === 'refund_rejected') return deps.store.settleVoid(s.id, false, source)
  if (label.status === 'success' && source === 'reconcile') {
    // Shippo has no refund for it (the void request never reached Shippo): ask again.
    const r = await deps.shippo.voidLabel(s.shippo_transaction_id)
    if (r.status === 'success') return deps.store.settleVoid(s.id, true, source)
    if (r.status === 'error') return deps.store.settleVoid(s.id, false, source)
  }
  return 'void_requested'
}

/** Processes stored webhook events (oldest first). Safe with several workers: each event is claimed per attempt. */
export async function processShippoEvents(deps: TrackingDeps, limit = 20) {
  const report = { processed: 0, ignored: 0, failed: 0 }
  for (const e of await deps.store.dueEvents(limit)) {
    if (!(await deps.store.claimEvent(e.id, e.attempts))) continue
    try {
      let outcome = 'no_matching_label'
      if (e.event_type === 'track_updated') {
        const [carrier, tn] = e.object_id.split(':')
        const list = (await deps.store.shipmentsByTracking(carrier!, tn!)).filter((s) => ['label_purchased', 'in_transit', 'failure'].includes(s.status))
        for (const s of list) outcome = await track(deps, s, 'webhook')
      } else {
        const s = await deps.store.shipmentByTransaction(e.object_id)
        if (s?.status === 'void_requested') outcome = await settleVoid(deps, s, 'webhook')
        else if (s) outcome = 'nothing_to_do'
      }
      const ignored = outcome === 'no_matching_label' || outcome === 'nothing_to_do'
      await deps.store.finishEvent(e.id, ignored ? 'ignored' : 'processed', outcome)
      report[ignored ? 'ignored' : 'processed']++
    } catch (err) {
      const code = err instanceof ShippoError ? `shippo_${err.code}` : String((err as any)?.message ?? 'error').split(':')[0]!.slice(0, 60)
      deps.log({ event: 'shippo_event_failed', eventId: e.id, attempt: e.attempts + 1, code, ...(err instanceof ShippoError ? { httpStatus: err.status } : {}) })
      await deps.store.finishEvent(e.id, 'failed', code.slice(0, 200))
      report.failed++
    }
  }
  return report
}

/** Re-tracks labels that haven't been checked recently and asks again about voids still waiting. */
export async function reconcileShipments(deps: TrackingDeps, limit = 25) {
  const now = deps.now().getTime(), report = { tracked: 0, voidsSettled: 0, failed: 0 }
  const due = await deps.store.dueForTracking(new Date(now - TRACKING_RECHECK_MS), new Date(now - TRACKING_MAX_AGE_DAYS * 86_400_000), limit)
  for (const s of due) {
    try { await track(deps, s, 'reconcile'); report.tracked++ }
    catch (err) { report.failed++; deps.log({ shipmentId: s.id, ...(err instanceof ShippoError ? err.toLog() : { code: String((err as any)?.message ?? '').split(':')[0] }), stage: 'reconcile' }) }
  }
  for (const s of await deps.store.pendingVoids(limit)) {
    try { if ((await settleVoid(deps, s, 'reconcile')) !== 'void_requested') report.voidsSettled++ }
    catch (err) { report.failed++; deps.log({ shipmentId: s.id, ...(err instanceof ShippoError ? err.toLog() : { code: String((err as any)?.message ?? '').split(':')[0] }), stage: 'void_reconcile' }) }
  }
  return report
}

/** SQL for the tracking store (vb_app; 0022 grants). */
export function createTrackingStore(sql: any): TrackingStore {
  return {
    async insertEvent(e) {
      const rows = await sql`insert into shippo_webhook_events (id, dedupe_key, event_type, object_id, authenticated_by)
        values (${e.id}, ${e.dedupe_key}, ${e.event_type}, ${e.object_id}, ${e.authenticated_by}) on conflict (dedupe_key) do nothing returning id`
      return rows.length > 0
    },
    async dueEvents(limit) {
      return await sql`select id, event_type, object_id, status, attempts from shippo_webhook_events
        where status in ('pending', 'failed') and attempts < ${MAX_EVENT_ATTEMPTS} order by received_at limit ${limit}`
    },
    async claimEvent(id, attempts) {
      const rows = await sql`update shippo_webhook_events set attempts = attempts + 1 where id = ${id} and attempts = ${attempts} and status in ('pending', 'failed') returning id`
      return rows.length > 0
    },
    async finishEvent(id, status, outcome) {
      await sql`update shippo_webhook_events set status = ${status}, outcome = ${outcome.slice(0, 200)},
        processed_at = ${status === 'failed' ? null : new Date()} where id = ${id}`
    },
    async shipmentsByTracking(carrier, tn) {
      return (await sql`select * from shipments where tracking_number = ${tn}`).filter((s: ShipmentRow) => carrierToken(s.carrier) === carrier)
    },
    async shipmentByTransaction(id) { const [row] = await sql`select * from shipments where shippo_transaction_id = ${id}`; return row ?? null },
    async dueForTracking(before, since, limit) {
      return await sql`select * from shipments where status in ('label_purchased', 'in_transit', 'failure') and created_at > ${since}
        and (last_tracking_check_at is null or last_tracking_check_at < ${before}) order by last_tracking_check_at nulls first limit ${limit}`
    },
    async pendingVoids(limit) { return await sql`select * from shipments where status = 'void_requested' order by updated_at limit ${limit}` },
    async applyTracking(id, status, carrierStatus, source) {
      return await sql.begin(async (tx: any) => {
        const [vo] = await tx`select v.id, v.status from vendor_orders v join shipments s on s.vendor_order_id = v.id where s.id = ${id} for update of v`
        await tx`select apply_tracking_status(${id}, ${status}, ${carrierStatus.slice(0, 40)}, ${source})`
        const [after] = await tx`select status from vendor_orders where id = ${vo.id}`
        return { before: vo.status, after: after.status }
      })
    },
    async settleVoid(id, refunded, source) { const [row] = await sql`select settle_label_void(${id}, ${refunded}, ${source}) as status`; return row.status },
    async touchTracking(id) { await sql`update shipments set last_tracking_check_at = now() where id = ${id}` },
  }
}
