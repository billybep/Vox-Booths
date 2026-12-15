import { describe, expect, test } from 'bun:test'
import { sellerMoney, weekStartOf, type MoneyVendorOrder } from '../src/lib/seller-money'

// Wednesday 2026-12-16, 3 pm ET.
const NOW = new Date('2026-12-16T20:00:00Z')
const vo = (id: string, status: string, created_at: string, payout = 950, over: Partial<MoneyVendorOrder> = {}): MoneyVendorOrder =>
  ({ id, status, created_at, subtotal_cents: 1000, shipping_cents: 200, platform_fee_cents: 50, payout_cents: payout, ...over })

describe('weekStartOf (Monday, America/New_York)', () => {
  test('a Sunday late evening ET is still the previous week, though it is Monday in UTC', () => {
    expect(weekStartOf(new Date('2026-12-14T03:30:00Z'))).toBe('2026-12-07')   // Sun 13 Dec, 10:30 pm ET
    expect(weekStartOf(new Date('2026-12-14T05:00:00Z'))).toBe('2026-12-14')   // Mon 14 Dec, 12 am ET
  })
  test('across a year end and a DST change', () => {
    expect(weekStartOf(new Date('2027-01-01T12:00:00Z'))).toBe('2026-12-28')
    expect(weekStartOf(new Date('2027-03-14T12:00:00Z'))).toBe('2027-03-08')   // Sunday of the spring change
  })
})

describe('sellerMoney', () => {
  test('12 weeks, oldest first, ending with the current week; empty weeks are zero', () => {
    const m = sellerMoney([], [], NOW)
    expect(m.weeks).toHaveLength(12)
    expect([m.weeks[0]!.weekStart, m.weeks.at(-1)!.weekStart]).toEqual(['2026-09-28', '2026-12-14'])
    expect(m.totals).toEqual({ orders: 0, salesCents: 0, feeCents: 0, labelCents: 0, earningsCents: 0 })
    expect(m.hold).toBeNull()
    expect(m.payouts).toEqual({ paidCents: 0, heldCents: 0, sendingCents: 0, needsReviewCents: 0, readyCents: 0, inProgressCents: 0, lastPaidAt: null })
  })

  test('orders land in their ET week; cancelled and refunded count nowhere; older orders are outside the weeks but still in payouts', () => {
    const m = sellerMoney([
      vo('a', 'delivered', '2026-12-15T15:00:00Z'), vo('b', 'shipped', '2026-12-14T06:00:00Z', 1900, { subtotal_cents: 2000, platform_fee_cents: 100 }),
      vo('c', 'refunded', '2026-12-15T15:00:00Z'), vo('d', 'cancelled', '2026-12-15T15:00:00Z'),
      vo('e', 'picked_up', '2026-12-08T15:00:00Z'), vo('old', 'delivered', '2026-01-05T15:00:00Z', 700),
    ], [], NOW)
    expect(m.weeks.at(-1)).toEqual({ weekStart: '2026-12-14', orders: 2, salesCents: 3400, feeCents: 150, labelCents: 0, earningsCents: 2850 })
    expect(m.weeks.at(-2)).toEqual({ weekStart: '2026-12-07', orders: 1, salesCents: 1200, feeCents: 50, labelCents: 0, earningsCents: 950 })
    expect(m.totals).toEqual({ orders: 3, salesCents: 4600, feeCents: 200, labelCents: 0, earningsCents: 3800 })
    expect([m.payouts.readyCents, m.payouts.inProgressCents]).toEqual([950 + 950 + 700, 1900])
  })

  test('shipping labels come off earnings and the ready and in-progress amounts (what the transfer will send)', () => {
    const m = sellerMoney([vo('l1', 'delivered', '2026-12-15T15:00:00Z', 950, { label_cost_cents: 545 }), vo('l2', 'awaiting_shipment', '2026-12-15T15:00:00Z', 950, { label_cost_cents: 300 })], [], NOW)
    expect(m.weeks.at(-1)).toMatchObject({ orders: 2, labelCents: 845, earningsCents: 950 * 2 - 845 })
    expect([m.payouts.readyCents, m.payouts.inProgressCents]).toEqual([405, 650])
  })

  test('each live order is in exactly one payout bucket, by its transfer first', () => {
    const orders = [vo('p1', 'delivered', '2026-12-01T15:00:00Z'), vo('p2', 'picked_up', '2026-12-02T15:00:00Z', 500), vo('s1', 'delivered', '2026-12-03T15:00:00Z', 300),
      vo('s2', 'delivered', '2026-12-03T15:00:00Z', 200), vo('f1', 'delivered', '2026-12-04T15:00:00Z', 400), vo('r1', 'delivered', '2026-12-05T15:00:00Z', 100),
      vo('i1', 'awaiting_shipment', '2026-12-15T15:00:00Z', 60)]
    const m = sellerMoney(orders, [
      { vendor_order_id: 'p1', state: 'succeeded', amount_cents: 950, completed_at: '2026-12-05T10:00:00Z' },
      { vendor_order_id: 'p2', state: 'succeeded', amount_cents: 500, completed_at: '2026-12-09T10:00:00Z' },
      { vendor_order_id: 's1', state: 'pending', amount_cents: 300, completed_at: null }, { vendor_order_id: 's2', state: 'in_flight', amount_cents: 200, completed_at: null },
      { vendor_order_id: 'f1', state: 'needs_reconciliation', amount_cents: 400, completed_at: null },
    ], NOW)
    expect(m.payouts).toEqual({ paidCents: 1450, heldCents: 0, sendingCents: 500, needsReviewCents: 400, readyCents: 100, inProgressCents: 60, lastPaidAt: '2026-12-09T10:00:00.000Z' })
    const all = m.payouts.paidCents + m.payouts.heldCents + m.payouts.sendingCents + m.payouts.needsReviewCents + m.payouts.readyCents + m.payouts.inProgressCents
    expect(all).toBe(orders.reduce((a, o) => a + o.payout_cents, 0))
  })

  test('amounts stay integer cents; a non-integer value from a bad row counts as 0, never a float', () => {
    const m = sellerMoney([vo('x', 'delivered', '2026-12-15T15:00:00Z', 10.5 as any)], [], NOW)
    expect([m.weeks.at(-1)!.earningsCents, m.payouts.readyCents]).toEqual([0, 0])
    expect(Number.isInteger(m.totals.salesCents)).toBe(true)
  })
  test('a transfer waiting for the new-seller hold is "held", not "sending"; the hold shows until it ends', () => {
    const orders = [vo('h1', 'delivered', '2026-12-10T15:00:00Z', 700), vo('s1', 'delivered', '2026-12-10T15:00:00Z', 300)]
    const transfers = [{ vendor_order_id: 'h1', state: 'pending', amount_cents: 700, completed_at: null, last_error_code: 'PAYOUT_HOLD' },
      { vendor_order_id: 's1', state: 'pending', amount_cents: 300, completed_at: null, last_error_code: 'CONNECT_NOT_READY' }]
    const m = sellerMoney(orders, transfers, NOW, 12, '2026-12-24T15:00:00.000Z')
    expect([m.payouts.heldCents, m.payouts.sendingCents, m.hold]).toEqual([700, 300, { until: '2026-12-24T15:00:00.000Z' }])
    expect(sellerMoney(orders, transfers, new Date('2026-12-24T15:00:00Z'), 12, '2026-12-24T15:00:00.000Z').hold).toBeNull()
  })
})
