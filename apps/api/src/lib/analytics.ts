// Sales insights for My Shop Dashboard and Marketplace Admin, computed from paid vendor orders that were not cancelled
// or refunded (the rows the dashboards already load). Integer cents only; no visitor tracking, no migration.

export interface InsightRow {
  items?: { productId?: string; slug?: string; title?: string; quantity?: number; lineCents?: number }[] | null
  subtotal_cents: number; created_at: string | Date; shop_id?: string; shop_name?: string
}
const DAY = 86_400_000

/** Monday 00:00 UTC of the week holding t. */
export function weekStart(t: number) {
  const d = new Date(t); d.setUTCHours(0, 0, 0, 0)
  return d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY
}

export function salesInsights(rows: InsightRow[], now = new Date(), opts: { weeks?: number; top?: number; shops?: boolean } = {}) {
  const weeks = opts.weeks ?? 8, top = opts.top ?? 5, t = now.getTime()
  const at = (r: InsightRow) => new Date(r.created_at).getTime()
  const firstWeek = weekStart(t) - (weeks - 1) * 7 * DAY
  const weekly = Array.from({ length: weeks }, (_, i) => ({ weekStart: new Date(firstWeek + i * 7 * DAY).toISOString().slice(0, 10), orders: 0, salesCents: 0 }))
  const last30 = { orders: 0, salesCents: 0 }, prev30 = { orders: 0, salesCents: 0 }
  const products = new Map<string, { productId: string; slug: string; title: string; units: number; salesCents: number }>()
  const shops = new Map<string, { shopId: string; name: string; orders: number; salesCents: number }>()
  for (const r of rows) {
    const when = at(r), cents = Number.isSafeInteger(r.subtotal_cents) ? r.subtotal_cents : 0
    if (!Number.isFinite(when) || when > t) continue
    const wi = Math.floor((weekStart(when) - firstWeek) / (7 * DAY))
    if (wi >= 0 && wi < weeks) { weekly[wi]!.orders++; weekly[wi]!.salesCents += cents }
    const age = t - when
    if (age < 30 * DAY) {
      last30.orders++; last30.salesCents += cents
      for (const it of r.items || []) {
        if (!it?.productId) continue
        const p = products.get(it.productId) ?? { productId: it.productId, slug: it.slug || '', title: it.title || '', units: 0, salesCents: 0 }
        p.units += Number.isSafeInteger(it.quantity) ? it.quantity! : 0
        p.salesCents += Number.isSafeInteger(it.lineCents) ? it.lineCents! : 0
        products.set(it.productId, p)
      }
      if (opts.shops && r.shop_id) {
        const s = shops.get(r.shop_id) ?? { shopId: r.shop_id, name: r.shop_name || '', orders: 0, salesCents: 0 }
        s.orders++; s.salesCents += cents; shops.set(r.shop_id, s)
      }
    } else if (age < 60 * DAY) { prev30.orders++; prev30.salesCents += cents }
  }
  const rank = <T extends { salesCents: number }>(list: T[], key: (x: T) => number) => list.sort((a, b) => key(b) - key(a) || b.salesCents - a.salesCents).slice(0, top)
  return {
    weekly, last30, prev30,
    averageOrderCents: last30.orders ? Math.round(last30.salesCents / last30.orders) : null,
    topProducts: rank([...products.values()], (p) => p.units),
    ...(opts.shops ? { topShops: rank([...shops.values()], (s) => s.salesCents) } : {}),
  }
}
