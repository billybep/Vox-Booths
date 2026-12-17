// Chargeback protection (migration 0024). Stripe Connect with separate charges and transfers means a dispute on a
// buyer's charge is taken from the platform balance. This module records each shop order's share of a dispute, how much
// the seller was already paid for it (what can be recovered), and holds the shop's further transfers while a dispute is
// open or lost and not yet recovered.
//
// It never moves money. Recovery itself (a Stripe transfer reversal from the seller's connected account) is done by
// staff in the Stripe Dashboard for now and recorded here as 'recovered' (or 'written_off'). Automating the reversal is
// the next step and needs Voxlumedia's approval of the seller terms first.
//
// All amounts are integer cents (CLAUDE.md rule 1) and computed here, never in a frontend (rule 2).

import { fail } from './http'

export type DisputeStatus = 'open' | 'won' | 'lost' | 'recovered' | 'written_off'
export const DISPUTE_HOLD_CODE = 'DISPUTE_HOLD'
/** Statuses that hold the shop's transfers. */
export const HOLDING_STATUSES: DisputeStatus[] = ['open', 'lost']
export const DISPUTE_EVENTS = ['charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed', 'charge.dispute.funds_withdrawn', 'charge.dispute.funds_reinstated']

/** Stripe's dispute status -> ours. Anything not final yet stays open. */
export function disputeStatus(stripeStatus: unknown): 'open' | 'won' | 'lost' {
  if (stripeStatus === 'won') return 'won'
  if (stripeStatus === 'lost') return 'lost'
  return 'open'
}

/**
 * Splits `total` cents across `weights` in proportion, as whole cents that add up exactly to `total`
 * (largest remainder; ties go to the earlier entry). Zero total weight gives zeros.
 */
export function allocateCents(total: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('total must be whole cents')
  if (weights.some(w => !Number.isSafeInteger(w) || w < 0)) throw new Error('weights must be whole cents')
  const sum = weights.reduce((a, b) => a + b, 0)
  if (sum === 0) return weights.map(() => 0)
  const base = weights.map(w => Math.floor((total * w) / sum))
  let left = total - base.reduce((a, b) => a + b, 0)
  const order = weights.map((w, i) => ({ i, r: (total * w) % sum })).sort((a, b) => b.r - a.r || a.i - b.i)
  for (const { i } of order) { if (left <= 0) break; base[i] += 1; left -= 1 }
  return base
}

export interface DisputeShopOrder { id: string; shop_id: string; total_cents: number; transferred_cents: number }
export interface DisputeShare { vendorOrderId: string; shopId: string; amountCents: number; transferredCents: number; recoveryCents: number }

/** Each shop order's share of the disputed amount and what can be recovered from its seller. */
export function disputeShares(disputedCents: number, shopOrders: DisputeShopOrder[]): DisputeShare[] {
  const split = allocateCents(disputedCents, shopOrders.map(v => v.total_cents))
  return shopOrders.map((v, i) => ({ vendorOrderId: v.id, shopId: v.shop_id, amountCents: split[i], transferredCents: v.transferred_cents,
    recoveryCents: Math.min(split[i], v.transferred_cents) }))
}

/** Whether a resolution by staff is allowed (rule 9; the database trigger enforces the same). */
export function canResolve(from: DisputeStatus, to: string): to is 'recovered' | 'written_off' {
  return from === 'lost' && (to === 'recovered' || to === 'written_off')
}

export interface DisputeRow {
  id: string; stripe_dispute_id: string; stripe_charge_id: string; order_id: string; vendor_order_id: string; shop_id: string
  shop_name?: string; amount_cents: number; transferred_cents: number; recovery_cents: number; reason: string
  status: DisputeStatus; note: string; resolved_by: string | null; resolved_at: Date | string | null; created_at: Date | string; updated_at: Date | string
}
const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null)
/** Staff view. */
export const disputeDto = (d: DisputeRow) => ({
  id: d.id, stripeDisputeId: d.stripe_dispute_id, orderId: d.order_id, vendorOrderId: d.vendor_order_id,
  shop: { id: d.shop_id, name: d.shop_name ?? null }, amountCents: d.amount_cents, transferredCents: d.transferred_cents,
  recoveryCents: d.recovery_cents, reason: d.reason, status: d.status, note: d.note, resolvedBy: d.resolved_by,
  resolvedAt: iso(d.resolved_at), createdAt: iso(d.created_at), updatedAt: iso(d.updated_at),
})
/** Seller view: no Stripe ids, no staff notes. */
export const sellerDisputeDto = (d: DisputeRow) => ({
  id: d.id, vendorOrderId: d.vendor_order_id, amountCents: d.amount_cents, recoveryCents: d.recovery_cents,
  reason: d.reason, status: d.status, createdAt: iso(d.created_at),
})

export interface DisputeStore {
  /** The paid Stripe order for a charge, or null. */
  orderForCharge(chargeId: string): Promise<{ id: string } | null>
  /** The order's shop orders with their totals and what was transferred (succeeded transfers only). */
  shopOrders(orderId: string): Promise<DisputeShopOrder[]>
  /** Inserts the row, or moves an existing 'open' row to `status`. Returns whether anything changed. */
  upsert(row: { id: string; stripe_dispute_id: string; stripe_charge_id: string; order_id: string; vendor_order_id: string; shop_id: string;
    amount_cents: number; transferred_cents: number; recovery_cents: number; reason: string; status: 'open' | 'won' | 'lost'; livemode: boolean }): Promise<boolean>
  audit(actor: string, action: string): Promise<void>
}

/** Raised when the table does not exist yet (before 0024): Stripe retries the event later. */
export const disputesUnavailable = (): never => fail(503, 'DISPUTES_UNAVAILABLE', 'Dispute records are not available yet; retry this event.')
export const isMissingTable = (e: any) => e?.errno === '42P01' || e?.code === '42P01'

export function createDisputeRecorder(store: DisputeStore, deps: { uid: (p: string) => string; alert?: (key: string, text: string) => unknown }) {
  /** Applies one Stripe dispute object. 'ignored' when it is not for a paid VoxBooths order. */
  return async (dispute: any, livemode: boolean): Promise<'applied' | 'ignored'> => {
    const chargeId = typeof dispute?.charge === 'string' ? dispute.charge : dispute?.charge?.id
    if (typeof dispute?.id !== 'string' || !/^(dp|du)_/.test(dispute.id) || typeof chargeId !== 'string' ||
        !Number.isSafeInteger(dispute.amount) || dispute.amount < 0 || (dispute.currency && dispute.currency !== 'usd'))
      fail(400, 'INVALID_STRIPE_EVENT', 'Invalid dispute')
    try {
      const order = await store.orderForCharge(chargeId)
      if (!order) { await store.audit('stripe', `Dispute ${dispute.id} on ${chargeId}: no matching order; review in Stripe`); return 'ignored' }
      const status = disputeStatus(dispute.status), reason = String(dispute.reason || '').slice(0, 60)
      let changed = false
      for (const s of disputeShares(dispute.amount, await store.shopOrders(order.id))) {
        changed = await store.upsert({ id: deps.uid('sdp'), stripe_dispute_id: dispute.id, stripe_charge_id: chargeId, order_id: order.id,
          vendor_order_id: s.vendorOrderId, shop_id: s.shopId, amount_cents: s.amountCents, transferred_cents: s.transferredCents,
          recovery_cents: s.recoveryCents, reason, status, livemode }) || changed
      }
      if (changed) {
        await store.audit('stripe', `Dispute ${dispute.id} on order ${order.id}: ${status}`)
        if (status !== 'won') void deps.alert?.('dispute:' + dispute.id + ':' + status, `Chargeback ${status} on order ${order.id} (${dispute.amount} cents, ${reason || 'no reason'}). Seller transfers for this order's shops are held.`)
      }
      return changed ? 'applied' : 'ignored'
    } catch (e) {
      if (isMissingTable(e)) disputesUnavailable()
      throw e
    }
  }
}
