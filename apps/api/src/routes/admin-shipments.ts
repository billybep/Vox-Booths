// Marketplace Admin: shipments (Shippo labels and their tracking). Read-only for support staff (orders:read): which
// labels are moving, stuck (failure, returned, void pending) or not checked lately, plus the webhook inbox backlog.
// Before migration 0022 the list is empty and `available` is false.
import { Router, invalid } from '../lib/http'

export const ADMIN_SHIPMENT_STATUSES = ['label_purchased', 'in_transit', 'delivered', 'returned', 'failure', 'void_requested', 'voided'] as const
export type AdminShipmentStatus = typeof ADMIN_SHIPMENT_STATUSES[number]

export interface AdminShipmentRow {
  id: string; vendor_order_id: string; order_id: string; shop_id: string; shop_name: string; status: string; status_source: string
  carrier_status: string; carrier: string; service_name: string; service_token: string; tracking_number: string; tracking_url: string
  label_cost_cents: number; created_at: Date | string; updated_at: Date | string; last_tracking_check_at: Date | string | null
}
export interface AdminShipmentStore {
  list(status: AdminShipmentStatus | null, q: string, limit: number): Promise<AdminShipmentRow[]>
  inbox(): Promise<{ pending: number; failed: number; gaveUp: number }>
}
export interface AdminShipmentDeps { store: AdminShipmentStore; authorize(ctx: any): Promise<unknown> }

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null)
export const adminShipmentDto = (s: AdminShipmentRow) => ({
  id: s.id, vendorOrderId: s.vendor_order_id, orderId: s.order_id, shop: { id: s.shop_id, name: s.shop_name },
  status: s.status, statusSource: s.status_source, carrierStatus: s.carrier_status || null, carrier: s.carrier,
  service: s.service_name || s.service_token, trackingNumber: s.tracking_number, trackingUrl: s.tracking_url || null,
  labelCostCents: s.label_cost_cents, purchasedAt: iso(s.created_at), updatedAt: iso(s.updated_at), lastCheckedAt: iso(s.last_tracking_check_at),
})

let cached: Promise<AdminShipmentDeps> | null = null
const realDeps = (): Promise<AdminShipmentDeps> => (cached ??= (async () => {
  const [{ sql }, { requirePermission }, { MAX_EVENT_ATTEMPTS }] = await Promise.all([import('../lib/db'), import('../lib/auth'), import('../lib/shippo-tracking')])
  const s = sql as any
  return {
    authorize: (ctx) => requirePermission(ctx, 'orders:read'),
    store: {
      async list(status, q, limit) {
        return await s`select sh.id, sh.vendor_order_id, vo.order_id, sh.shop_id, coalesce(sp.name, '') as shop_name, sh.status, sh.status_source,
            sh.carrier_status, sh.carrier, sh.service_name, sh.service_token, sh.tracking_number, sh.tracking_url, sh.label_cost_cents,
            sh.created_at, sh.updated_at, sh.last_tracking_check_at
          from shipments sh join vendor_orders vo on vo.id = sh.vendor_order_id left join shops sp on sp.id = sh.shop_id
          where true ${status ? s`and sh.status = ${status}` : s``}
            ${q ? s`and (sh.tracking_number ilike ${'%' + q + '%'} or vo.order_id ilike ${'%' + q + '%'} or sh.vendor_order_id ilike ${'%' + q + '%'})` : s``}
          order by sh.updated_at desc limit ${limit}`
      },
      async inbox() {
        const [row] = await s`select count(*) filter (where status = 'pending')::int as pending,
            count(*) filter (where status = 'failed' and attempts < ${MAX_EVENT_ATTEMPTS})::int as failed,
            count(*) filter (where status = 'failed' and attempts >= ${MAX_EVENT_ATTEMPTS})::int as "gaveUp"
          from shippo_webhook_events`
        return row
      },
    },
  }
})())

const missing = (e: any) => e?.errno === '42P01' || e?.code === '42P01'

export function adminShipmentRoutes(r: Router, injected?: AdminShipmentDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())
  r.get('/api/admin/shipments', async (ctx) => {
    const d = await deps()
    await d.authorize(ctx)
    const raw = (ctx.query.get('status') || '').trim()
    if (raw && !(ADMIN_SHIPMENT_STATUSES as readonly string[]).includes(raw)) throw invalid([{ field: 'status', message: `Use one of: ${ADMIN_SHIPMENT_STATUSES.join(', ')}.` }])
    const q = (ctx.query.get('q') || '').trim().slice(0, 64)
    try {
      const [rows, inbox] = await Promise.all([d.store.list((raw || null) as AdminShipmentStatus | null, q, 200), d.store.inbox()])
      return { available: true, shipments: rows.map(adminShipmentDto), inbox }
    } catch (e) {
      if (missing(e)) return { available: false, shipments: [], inbox: { pending: 0, failed: 0, gaveUp: 0 } }
      throw e
    }
  })
}
