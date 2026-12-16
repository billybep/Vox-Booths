'use client'
// Sales insights panel for My Shop Dashboard and Marketplace Admin. The API computes every number (lib/analytics.ts);
// this only draws them: weekly sales as one-series bars with a hover/focus label, a table for screen readers, the last
// 30 days against the 30 before, and the top products (and top makers for staff).
import { useState } from 'react'
import { formatCents } from '../lib/format'
import { href } from '../lib/router'

export type Insights = {
  weekly: { weekStart: string; orders: number; salesCents: number }[]
  last30: { orders: number; salesCents: number }; prev30: { orders: number; salesCents: number }
  averageOrderCents: number | null
  topProducts: { productId: string; slug: string; title: string; units: number; salesCents: number }[]
  topShops?: { shopId: string; name: string; orders: number; salesCents: number }[]
}

const weekLabel = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

function change(now: number, before: number) {
  if (!before) return now ? 'New in the last 30 days' : 'No sales yet'
  const pct = Math.round(((now - before) / before) * 100)
  return pct === 0 ? 'Same as the 30 days before' : `${pct > 0 ? '+' : ''}${pct}% vs the 30 days before`
}

export function SalesInsights({ data, productLink = (p) => '/product/' + p.slug }: { data?: Insights | null; productLink?: (p: Insights['topProducts'][number]) => string }) {
  const [active, setActive] = useState<number | null>(null)
  if (!data) return null
  const max = Math.max(1, ...data.weekly.map((w) => w.salesCents))
  const shown = active ?? data.weekly.length - 1
  const w = data.weekly[shown]
  return <div className="flex flex-col gap-5">
    <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-3">
      <div className="rounded-xl bg-canvas px-3 py-3"><dt className="text-xs font-medium text-muted">Sales, last 30 days</dt><dd className="m-0 mt-1 text-xl font-bold tabular-nums text-ink">{formatCents(data.last30.salesCents)}</dd><dd className="m-0 text-xs text-muted">{change(data.last30.salesCents, data.prev30.salesCents)}</dd></div>
      <div className="rounded-xl bg-canvas px-3 py-3"><dt className="text-xs font-medium text-muted">Orders, last 30 days</dt><dd className="m-0 mt-1 text-xl font-bold tabular-nums text-ink">{data.last30.orders}</dd><dd className="m-0 text-xs text-muted">{data.prev30.orders} the 30 days before</dd></div>
      <div className="col-span-2 rounded-xl bg-canvas px-3 py-3 sm:col-span-1"><dt className="text-xs font-medium text-muted">Average order</dt><dd className="m-0 mt-1 text-xl font-bold tabular-nums text-ink">{data.averageOrderCents == null ? '—' : formatCents(data.averageOrderCents)}</dd><dd className="m-0 text-xs text-muted">Items only, last 30 days</dd></div>
    </dl>

    <figure className="m-0">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-semibold text-ink">Weekly sales</span>
        {w && <span aria-live="polite" className="tabular-nums text-muted">Week of {weekLabel(w.weekStart)}: <b className="text-ink">{formatCents(w.salesCents)}</b> · {w.orders} {w.orders === 1 ? 'order' : 'orders'}</span>}
      </figcaption>
      <div aria-hidden="true" className="mt-3 flex h-32 items-end gap-1.5 border-b border-line" onMouseLeave={() => setActive(null)}>
        {data.weekly.map((x, i) => <button key={x.weekStart} type="button" tabIndex={-1} onMouseEnter={() => setActive(i)} onClick={() => setActive(i)}
          className="btn-reset group flex h-full flex-1 items-end" title={`${weekLabel(x.weekStart)}: ${formatCents(x.salesCents)}`}>
          <span className={'block w-full rounded-t-[4px] ' + (i === shown ? 'bg-vb-blue' : 'bg-[light-dark(#BCD2F7,#2E4A7A)] group-hover:bg-vb-blue')}
            style={{ height: x.salesCents ? `${Math.max(4, (x.salesCents / max) * 100)}%` : '2px' }} />
        </button>)}
      </div>
      <div aria-hidden="true" className="mt-1 flex justify-between text-[11px] text-muted"><span>{weekLabel(data.weekly[0]!.weekStart)}</span><span>This week</span></div>
      <table className="vb-sr-only"><caption>Weekly sales, last {data.weekly.length} weeks</caption>
        <thead><tr><th>Week of</th><th>Orders</th><th>Sales</th></tr></thead>
        <tbody>{data.weekly.map((x) => <tr key={x.weekStart}><td>{weekLabel(x.weekStart)}</td><td>{x.orders}</td><td>{formatCents(x.salesCents)}</td></tr>)}</tbody>
      </table>
    </figure>

    <div className={data.topShops ? 'grid gap-5 md:grid-cols-2' : ''}>
      <section aria-label="Top products, last 30 days">
        <h3 className="m-0 mb-2 text-sm font-semibold text-ink">Top products, last 30 days</h3>
        {data.topProducts.length ? <ol className="m-0 flex list-none flex-col p-0">
          {data.topProducts.map((p, i) => <li key={p.productId} className="flex min-h-11 items-center gap-3 border-b border-line text-sm last:border-0">
            <span className="w-5 text-right font-semibold tabular-nums text-muted">{i + 1}</span>
            {p.slug ? <a href={href(productLink(p))} className="min-w-0 flex-1 truncate font-medium text-ink no-underline hover:text-vb-link">{p.title}</a> : <span className="min-w-0 flex-1 truncate font-medium text-ink">{p.title}</span>}
            <span className="tabular-nums text-muted">{p.units} sold · {formatCents(p.salesCents)}</span>
          </li>)}
        </ol> : <p className="m-0 text-sm text-muted">No sales in the last 30 days yet.</p>}
      </section>
      {data.topShops && <section aria-label="Top makers, last 30 days">
        <h3 className="m-0 mb-2 text-sm font-semibold text-ink">Top makers, last 30 days</h3>
        {data.topShops.length ? <ol className="m-0 flex list-none flex-col p-0">
          {data.topShops.map((s, i) => <li key={s.shopId} className="flex min-h-11 items-center gap-3 border-b border-line text-sm last:border-0">
            <span className="w-5 text-right font-semibold tabular-nums text-muted">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate font-medium text-ink">{s.name}</span>
            <span className="tabular-nums text-muted">{s.orders} {s.orders === 1 ? 'order' : 'orders'} · {formatCents(s.salesCents)}</span>
          </li>)}
        </ol> : <p className="m-0 text-sm text-muted">No sales in the last 30 days yet.</p>}
      </section>}
    </div>
  </div>
}
