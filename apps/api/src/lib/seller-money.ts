// My Shop Dashboard › Money (Product Audit WP9). Earnings by week and where each payout stands, computed from data the
// API already has: the shop's paid vendor orders and their seller_transfer_operations rows. No migration, no new route:
// `money` is an additive field on GET /api/seller/payouts. All amounts are integer cents; nothing is computed in the web.
//
// Weeks are Monday-to-Sunday in America/New_York (the marketplace's time zone, like Bazaar Days and store hours). An
// order counts in the week it was placed. Cancelled and refunded orders count nowhere.
import { PAYOUT_HOLD_CODE } from './payout-hold'

export const MONEY_WEEKS = 12
const TZ = 'America/New_York'
const IN_PROGRESS = ['awaiting_shipment', 'shipped', 'preparing_pickup', 'ready_for_pickup']
const COMPLETED = ['delivered', 'picked_up']
const SENDING = ['pending', 'in_flight']
const NEEDS_REVIEW = ['failed', 'needs_reconciliation']

export interface MoneyVendorOrder {
  id: string; status: string; created_at: string | Date
  subtotal_cents: number; shipping_cents: number; platform_fee_cents: number; payout_cents: number
  /** Shipping labels bought for the order (migration 0022), deducted from what the seller is sent; absent before 0022. */
  label_cost_cents?: number | null
}
export interface MoneyTransfer { vendor_order_id: string; state: string; amount_cents: number; completed_at: string | Date | null; last_error_code?: string | null }

/** The transfer operations of these vendor orders (the caller passes only its own shop's ids). */
export async function transfersFor(q: any, vendorOrderIds: string[]): Promise<MoneyTransfer[]> {
  if (!vendorOrderIds.length) return []
  return [...await q`select vendor_order_id, state, amount_cents, completed_at, last_error_code from seller_transfer_operations
    where vendor_order_id in ${q(vendorOrderIds)}`]
}

/** earningsCents is after shipping labels (labelCents), which are deducted from the seller transfer. */
export interface MoneyWeek { weekStart: string; orders: number; salesCents: number; feeCents: number; labelCents: number; earningsCents: number }
export interface SellerMoney {
  timeZone: string
  /** MONEY_WEEKS weeks, oldest first, ending with the current week; weeks without orders are zero. */
  weeks: MoneyWeek[]
  /** Totals of `weeks`. */
  totals: { orders: number; salesCents: number; feeCents: number; labelCents: number; earningsCents: number }
  /**
   * Where the seller's share of each live order stands. Every live order is in exactly one bucket:
   * paid (Stripe transfer succeeded), held (queued, waiting for the new-seller payout hold to end), sending (transfer
   * queued or in flight), needsReview (transfer failed or needs
   * reconciliation by Marketplace Admin), ready (delivered or picked up, transfer not queued yet) and inProgress
   * (not yet delivered or picked up).
   */
  payouts: { paidCents: number; heldCents: number; sendingCents: number; needsReviewCents: number; readyCents: number; inProgressCents: number; lastPaidAt: string | null }
  /** The new-seller payout hold (lib/payout-hold.ts): `until` while it is running, else null. */
  hold: { until: string } | null
}

const ymd = (at: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(at).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}`
}
/** The Monday (YYYY-MM-DD, ET calendar) of the week containing `at`. */
export function weekStartOf(at: Date): string {
  const [y, m, d] = ymd(at).split('-').map(Number)
  const day = new Date(Date.UTC(y!, m! - 1, d!))
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
  return day.toISOString().slice(0, 10)
}
const addDays = (date: string, n: number) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const cents = (v: unknown) => (Number.isSafeInteger(v) ? (v as number) : 0)
/** The seller's share after shipping labels: what the transfer sends (lib/transfers.ts sellerTransferCents). */
const net = (vo: MoneyVendorOrder) => cents(vo.payout_cents) - cents(vo.label_cost_cents)

export function sellerMoney(orders: MoneyVendorOrder[], transfers: MoneyTransfer[], now: Date = new Date(), weeks = MONEY_WEEKS, holdUntil: string | null = null): SellerMoney {
  const current = weekStartOf(now)
  const list: MoneyWeek[] = Array.from({ length: weeks }, (_, i) => ({ weekStart: addDays(current, (i - weeks + 1) * 7), orders: 0, salesCents: 0, feeCents: 0, labelCents: 0, earningsCents: 0 }))
  const byWeek = new Map(list.map((w) => [w.weekStart, w]))
  const byOrder = new Map(transfers.map((t) => [t.vendor_order_id, t]))
  const payouts = { paidCents: 0, heldCents: 0, sendingCents: 0, needsReviewCents: 0, readyCents: 0, inProgressCents: 0, lastPaidAt: null as string | null }

  for (const vo of orders) {
    if (vo.status === 'cancelled' || vo.status === 'refunded') continue
    const w = byWeek.get(weekStartOf(new Date(vo.created_at)))
    if (w) {
      w.orders += 1
      w.salesCents += cents(vo.subtotal_cents) + cents(vo.shipping_cents)
      w.feeCents += cents(vo.platform_fee_cents)
      w.labelCents += cents(vo.label_cost_cents)
      w.earningsCents += net(vo)
    }
    const t = byOrder.get(vo.id)
    if (t?.state === 'succeeded') {
      payouts.paidCents += cents(t.amount_cents)
      const at = t.completed_at ? new Date(t.completed_at).toISOString() : null
      if (at && (!payouts.lastPaidAt || at > payouts.lastPaidAt)) payouts.lastPaidAt = at
    } else if (t?.state === 'pending' && t.last_error_code === PAYOUT_HOLD_CODE) payouts.heldCents += cents(t.amount_cents)
    else if (t && SENDING.includes(t.state)) payouts.sendingCents += cents(t.amount_cents)
    else if (t && NEEDS_REVIEW.includes(t.state)) payouts.needsReviewCents += cents(t.amount_cents)
    else if (COMPLETED.includes(vo.status)) payouts.readyCents += net(vo)
    else if (IN_PROGRESS.includes(vo.status)) payouts.inProgressCents += net(vo)
  }
  const totals = list.reduce((a, w) => ({ orders: a.orders + w.orders, salesCents: a.salesCents + w.salesCents, feeCents: a.feeCents + w.feeCents, labelCents: a.labelCents + w.labelCents, earningsCents: a.earningsCents + w.earningsCents }),
    { orders: 0, salesCents: 0, feeCents: 0, labelCents: 0, earningsCents: 0 })
  const hold = holdUntil && now.getTime() < Date.parse(holdUntil) ? { until: new Date(holdUntil).toISOString() } : null
  return { timeZone: TZ, weeks: list, totals, payouts, hold }
}
