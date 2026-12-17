// Chargeback protection routes (migration 0024; logic in lib/disputes.ts).
//   GET   /api/admin/disputes?status=        orders:read    newest 200, with totals still to recover
//   PATCH /api/admin/disputes/:id            orders:refund  { status: 'recovered' | 'written_off', note }  (only from 'lost')
//   GET   /api/seller/disputes               seller         the shop's own disputes and whether payouts are held
// Before 0024 the lists are empty and `available` is false; the PATCH answers 503.
import { Router, fail, invalid, notFound } from '../lib/http'
import { canResolve, createDisputeRecorder, disputeDto, isMissingTable, sellerDisputeDto, type DisputeRow, type DisputeStatus, type DisputeStore } from '../lib/disputes'

const STATUSES: DisputeStatus[] = ['open', 'won', 'lost', 'recovered', 'written_off']
const unavailable = (e: any) => { if (isMissingTable(e)) return true; throw e }

export interface DisputeRouteDeps {
  sql: any
  requirePermission(ctx: any, perm: string): Promise<{ email: string }>
  requireSeller(ctx: any): Promise<{ shop: { id: string } }>
}

let cached: Promise<DisputeRouteDeps> | null = null
const realDeps = (): Promise<DisputeRouteDeps> => (cached ??= (async () => {
  const [{ sql }, { requirePermission, requireSeller }] = await Promise.all([import('../lib/db'), import('../lib/auth')])
  return { sql, requirePermission, requireSeller }
})())

/** The SQL store used by the Stripe webhook (lib/stripe-webhooks.ts). */
export function sqlDisputeStore(sql: any): DisputeStore {
  return {
    async orderForCharge(chargeId) {
      const [o] = await sql`select id from orders where payment->>'chargeId' = ${chargeId} and payment->>'provider' = 'stripe' limit 1`
      return o ?? null
    },
    async shopOrders(orderId) {
      return await sql`select vo.id, vo.shop_id, (vo.subtotal_cents + vo.shipping_cents + vo.tax_cents)::int as total_cents,
          coalesce((select t.amount_cents from seller_transfer_operations t where t.vendor_order_id = vo.id and t.state = 'succeeded'), 0)::int as transferred_cents
        from vendor_orders vo where vo.order_id = ${orderId} order by vo.id`
    },
    async upsert(r) {
      const rows = await sql`insert into seller_disputes (id, stripe_dispute_id, stripe_charge_id, order_id, vendor_order_id, shop_id, amount_cents,
          transferred_cents, recovery_cents, reason, status, livemode)
        values (${r.id}, ${r.stripe_dispute_id}, ${r.stripe_charge_id}, ${r.order_id}, ${r.vendor_order_id}, ${r.shop_id}, ${r.amount_cents},
          ${r.transferred_cents}, ${r.recovery_cents}, ${r.reason}, ${r.status}, ${r.livemode})
        on conflict (stripe_dispute_id, vendor_order_id) do update set status = excluded.status
          where seller_disputes.status = 'open' and excluded.status <> 'open'
        returning id`
      return rows.length > 0
    },
    async audit(actor, action) { await sql`insert into audit_log (actor, action) values (${actor}, ${action})` },
  }
}

let recorder: ReturnType<typeof createDisputeRecorder> | null = null
/** Used by the Stripe webhook for charge.dispute.* events. */
export async function recordStripeDispute(dispute: any, livemode: boolean) {
  if (!recorder) {
    const [{ sql, uid }, { alerter }] = await Promise.all([import('../lib/db'), import('../lib/alerts')])
    recorder = createDisputeRecorder(sqlDisputeStore(sql), { uid, alert: (k, t) => alerter().alert(k, t) })
  }
  return recorder(dispute, livemode)
}

export function disputeRoutes(r: Router, deps: () => Promise<DisputeRouteDeps> = realDeps) {
  r.get('/api/admin/disputes', async (ctx) => {
    const { sql, requirePermission } = await deps()
    await requirePermission(ctx, 'orders:read')
    const status = ctx.query.get('status') || ''
    if (status && !STATUSES.includes(status as DisputeStatus)) invalid([{ field: 'status', message: 'Unknown status' }])
    try {
      const rows: DisputeRow[] = await sql`select d.*, s.name as shop_name from seller_disputes d join shops s on s.id = d.shop_id
        ${status ? sql`where d.status = ${status}` : sql``} order by d.created_at desc limit 200`
      const [t] = await sql`select coalesce(sum(recovery_cents) filter (where status = 'lost'), 0)::int as to_recover,
          count(*) filter (where status = 'open')::int as open, count(*) filter (where status = 'lost')::int as lost from seller_disputes`
      return { available: true, disputes: rows.map(disputeDto), totals: { toRecoverCents: t.to_recover, open: t.open, lost: t.lost } }
    } catch (e) { unavailable(e); return { available: false, disputes: [], totals: { toRecoverCents: 0, open: 0, lost: 0 } } }
  })

  r.patch('/api/admin/disputes/:id', async (ctx) => {
    const { sql, requirePermission } = await deps()
    const me = await requirePermission(ctx, 'orders:refund')
    const to = ctx.body?.status, note = String(ctx.body?.note ?? '').trim()
    if (to !== 'recovered' && to !== 'written_off') invalid([{ field: 'status', message: 'Choose recovered or written off' }])
    if (note.length > 500) invalid([{ field: 'note', message: 'Keep the note under 500 characters' }])
    if (to === 'written_off' && !note) invalid([{ field: 'note', message: 'Say why this amount is written off' }])
    try {
      return await sql.begin(async (tx: any) => {
        const [d]: DisputeRow[] = await tx`select * from seller_disputes where id = ${ctx.params.id} for update`
        if (!d) notFound('Dispute')
        if (!canResolve(d.status, to)) fail(409, 'INVALID_TRANSITION', `A ${d.status.replace('_', ' ')} dispute can’t be marked ${to.replace('_', ' ')}.`)
        const [u]: DisputeRow[] = await tx`update seller_disputes set status = ${to}, note = ${note}, resolved_by = ${me.email}, resolved_at = now()
          where id = ${d.id} returning *`
        await tx`insert into audit_log (actor, action) values (${me.email}, ${`Dispute ${d.id} (${d.vendor_order_id}) -> ${to}`})`
        return disputeDto(u)
      })
    } catch (e) { if (isMissingTable(e)) fail(503, 'DISPUTES_UNAVAILABLE', 'Dispute records are not available yet.'); throw e }
  })

  r.get('/api/seller/disputes', async (ctx) => {
    const { sql, requireSeller } = await deps()
    const { shop } = await requireSeller(ctx)
    try {
      const rows: DisputeRow[] = await sql`select * from seller_disputes where shop_id = ${shop.id} order by created_at desc limit 100`
      return { available: true, payoutsHeld: rows.some(d => d.status === 'open' || d.status === 'lost'), disputes: rows.map(sellerDisputeDto) }
    } catch (e) { unavailable(e); return { available: false, payoutsHeld: false, disputes: [] } }
  })
}
