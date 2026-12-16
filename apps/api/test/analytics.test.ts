// Sales insights (lib/analytics.ts). Synthetic vendor orders, fixed clock.
import { describe, expect, test } from 'bun:test'
import { salesInsights, weekStart } from '../src/lib/analytics'

const NOW = new Date('2026-12-16T12:00:00Z') // a Wednesday
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
const vo = (daysAgo: number, cents: number, items: any[] = [], shop = 'shp_a') => ({ subtotal_cents: cents, created_at: day(daysAgo), items, shop_id: shop, shop_name: shop.toUpperCase() })

describe('sales insights', () => {
  test('weeks start on Monday UTC', () => {
    expect(new Date(weekStart(NOW.getTime())).toISOString()).toBe('2026-12-14T00:00:00.000Z')
  })
  test('weekly totals, last 30 vs previous 30 days, average order', () => {
    const r = salesInsights([vo(0, 1000), vo(1, 2000), vo(10, 3000), vo(40, 5000), vo(100, 9999)], NOW)
    expect(r.weekly.length).toBe(8)
    expect(r.weekly.at(-1)).toEqual({ weekStart: '2026-12-14', orders: 2, salesCents: 3000 })
    expect(r.weekly.reduce((a, w) => a + w.orders, 0)).toBe(4) // the 100-day-old order is outside 8 weeks
    expect(r.last30).toEqual({ orders: 3, salesCents: 6000 })
    expect(r.prev30).toEqual({ orders: 1, salesCents: 5000 })
    expect(r.averageOrderCents).toBe(2000)
    for (const w of r.weekly) expect(Number.isInteger(w.salesCents)).toBe(true)
  })
  test('top products by units, then sales; top shops only when asked', () => {
    const mug = { productId: 'p1', slug: 'mug', title: 'Mug', quantity: 3, lineCents: 3000 }
    const bowl = { productId: 'p2', slug: 'bowl', title: 'Bowl', quantity: 1, lineCents: 5000 }
    const r = salesInsights([vo(1, 3000, [mug]), vo(2, 5000, [bowl], 'shp_b'), vo(3, 1000, [{ ...mug, quantity: 1, lineCents: 1000 }]), vo(45, 1, [{ ...bowl, quantity: 50 }])], NOW, { shops: true })
    expect(r.topProducts).toEqual([{ productId: 'p1', slug: 'mug', title: 'Mug', units: 4, salesCents: 4000 }, { productId: 'p2', slug: 'bowl', title: 'Bowl', units: 1, salesCents: 5000 }])
    expect(r.topShops).toEqual([{ shopId: 'shp_b', name: 'SHP_B', orders: 1, salesCents: 5000 }, { shopId: 'shp_a', name: 'SHP_A', orders: 2, salesCents: 4000 }])
    expect('topShops' in salesInsights([], NOW)).toBe(false)
  })
  test('empty and odd rows are safe', () => {
    const r = salesInsights([{ subtotal_cents: 1.5 as any, created_at: 'nope', items: null }, vo(-2, 100)], NOW)
    expect(r.last30.orders).toBe(0); expect(r.averageOrderCents).toBeNull(); expect(r.topProducts).toEqual([])
  })
})
