'use client'
// My Shop Dashboard › Payouts › Money (WP9). Shows `money` from GET /api/seller/payouts: earnings by week (ET, Monday to
// Sunday) and where each payout stands. The API computes every amount in integer cents; this file only displays them.
// An older API without `money` renders nothing.
import { useState } from 'react'
import { AlertTriangle, Banknote, CheckCircle2, Clock, Hourglass, Lock, Send } from 'lucide-react'
import { formatCents } from '../lib/format'
import { Panel } from './ui'

export interface MoneyWeek { weekStart: string; orders: number; salesCents: number; feeCents: number; labelCents?: number; earningsCents: number }
export interface SellerMoney {
  timeZone: string
  weeks: MoneyWeek[]
  totals: { orders: number; salesCents: number; feeCents: number; labelCents?: number; earningsCents: number }
  payouts: { paidCents: number; heldCents?: number; sendingCents: number; needsReviewCents: number; readyCents: number; inProgressCents: number; lastPaidAt: string | null }
  /** New-seller payout hold, while it runs (API from the payout-hold release on; older APIs leave it out). */
  hold?: { until: string } | null
}

const weekLabel = (ymd: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) =>
  new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(new Date(ymd + 'T00:00:00Z'))
const weekRange = (ymd: string) => {
  const end = new Date(ymd + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() + 6)
  return `${weekLabel(ymd)} – ${weekLabel(end.toISOString().slice(0, 10))}`
}
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

/** True when the API sent a usable `money` block. */
export const hasMoney = (m: any): m is SellerMoney => !!m && Array.isArray(m.weeks) && !!m.payouts && !!m.totals

export function MoneyPanels({ money }: { money: SellerMoney }) {
  return <>
    <EarningsByWeek money={money} />
    <PayoutStatus money={money} />
  </>
}

function EarningsByWeek({ money }: { money: SellerMoney }) {
  const { weeks, totals } = money
  const [active, setActive] = useState<number | null>(null)
  const max = Math.max(...weeks.map((w) => w.earningsCents), 0)
  const shown = active == null ? null : weeks[active]
  return <Panel title="Earnings by week">
    <p className="m-0 text-sm text-muted">Last {weeks.length} weeks</p>
    <p className="m-0 mt-0.5"><strong data-money="total" className="font-display text-[28px] font-normal tabular-nums text-ink">{formatCents(totals.earningsCents)}</strong>
      <span className="ml-2 text-sm text-muted">from {plural(totals.orders, 'order')}</span></p>
    {max === 0
      ? <p className="m-0 mt-4 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">No earnings in the last {weeks.length} weeks yet.</p>
      : <figure className="m-0 mt-4">
        {/* The figure: one series, one color, bars anchored to the baseline. The table below carries every value. */}
        <div className="relative mt-5" aria-hidden="true" onMouseLeave={() => setActive(null)}>
          <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-line" />
          <span className="pointer-events-none absolute left-0 top-0 -translate-y-full pb-0.5 text-[11px] tabular-nums text-muted">{formatCents(max)}</span>
          <div className="flex h-36 items-end gap-[2px] border-b border-outline">
            {weeks.map((w, i) => <div key={w.weekStart} className="flex h-full min-w-0 flex-1 cursor-default items-end" onMouseEnter={() => setActive(i)}>
              <div className={'w-full rounded-t-[4px] ' + (active === i ? 'bg-vb-link' : 'bg-vb-blue')}
                style={{ height: w.earningsCents ? `max(2px, ${(w.earningsCents / max) * 100}%)` : 0 }} />
            </div>)}
          </div>
          <div className="mt-1 flex gap-[2px] text-[11px] text-muted">
            {weeks.map((w, i) => <span key={w.weekStart} className={'flex min-w-0 flex-1 overflow-visible whitespace-nowrap ' + (i === weeks.length - 1 ? 'justify-end' : 'justify-center')}>{i % 3 === (weeks.length - 1) % 3 ? weekLabel(w.weekStart) : ''}</span>)}
          </div>
          {shown && <div role="presentation" className="pointer-events-none absolute -top-2 z-10 -translate-y-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-sm"
            style={{ left: `clamp(0px, calc(${((active! + 0.5) / weeks.length) * 100}% - 70px), calc(100% - 140px))`, width: 140 }}>
            <b className="block text-ink">Week of {weekLabel(shown.weekStart)}</b>
            <span className="block tabular-nums text-ink">{formatCents(shown.earningsCents)}</span>
            <span className="block text-muted">{plural(shown.orders, 'order')}</span>
          </div>}
        </div>
        <figcaption className="mt-2 text-xs text-muted">Your earnings for orders placed each week (Monday to Sunday, Eastern Time), after the platform fee{totals.labelCents ? ' and shipping labels' : ''}. Cancelled and refunded orders aren’t counted.</figcaption>
      </figure>}
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer font-semibold text-vb-link">Show as a table</summary>
      <div className="mt-2 overflow-x-auto">
        <table data-money="weeks" className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">Earnings by week</caption>
          <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
            <th scope="col" className="py-2 pr-3 font-semibold">Week</th><th scope="col" className="py-2 pr-3 text-right font-semibold">Orders</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Sales</th><th scope="col" className="py-2 pr-3 text-right font-semibold">Fee</th>{totals.labelCents ? <th scope="col" className="py-2 pr-3 text-right font-semibold">Labels</th> : null}
            <th scope="col" className="whitespace-nowrap py-2 text-right font-semibold">You earn</th>
          </tr></thead>
          <tbody>{[...weeks].reverse().map((w) => <tr key={w.weekStart} className="border-b border-line last:border-0">
            <th scope="row" className="whitespace-nowrap py-2 pr-3 font-normal text-ink">{weekRange(w.weekStart)}</th>
            <td className="py-2 pr-3 text-right tabular-nums">{w.orders}</td><td className="py-2 pr-3 text-right tabular-nums">{formatCents(w.salesCents)}</td>
            <td className="py-2 pr-3 text-right tabular-nums">{w.feeCents ? '−' + formatCents(w.feeCents) : formatCents(0)}</td>
            {totals.labelCents ? <td className="py-2 pr-3 text-right tabular-nums">{w.labelCents ? '−' + formatCents(w.labelCents) : formatCents(0)}</td> : null}
            <td className="py-2 text-right font-semibold tabular-nums">{formatCents(w.earningsCents)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </Panel>
}

const etDate = (iso: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }).format(new Date(iso))

function PayoutStatus({ money }: { money: SellerMoney }) {
  const p = money.payouts
  const rows: { key: string; label: string; detail: string; cents: number; icon: typeof Send; tone?: 'warn' }[] = [
    { key: 'paid', label: 'Paid to your bank', detail: p.lastPaidAt ? `Last payout sent ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }).format(new Date(p.lastPaidAt))}` : 'Stripe sends these to your bank', cents: p.paidCents, icon: CheckCircle2 },
    ...(money.hold || p.heldCents ? [{ key: 'held', label: 'On hold for new shops', detail: money.hold ? `Sent after ${etDate(money.hold.until)}` : 'Sent soon: the hold has ended', cents: p.heldCents ?? 0, icon: Lock }] : []),
    { key: 'sending', label: 'Being sent', detail: 'Stripe is sending these now', cents: p.sendingCents, icon: Send },
    { key: 'ready', label: 'Ready to send', detail: 'Delivered or picked up; sent once payouts are active', cents: p.readyCents, icon: Banknote },
    { key: 'inProgress', label: 'Waiting for delivery', detail: 'Paid orders not yet delivered or picked up', cents: p.inProgressCents, icon: Clock },
    ...(p.needsReviewCents > 0 ? [{ key: 'needsReview', label: 'Being checked', detail: 'Our team is looking into these transfers. You don’t need to do anything.', cents: p.needsReviewCents, icon: AlertTriangle, tone: 'warn' as const }] : []),
  ]
  return <Panel title="Payouts: pending and paid">
    {money.hold && <p data-payout-hold className="m-0 mb-4 flex items-start gap-2 rounded-xl bg-vb-wash px-3.5 py-3 text-sm leading-relaxed text-chip-ink">
      <Lock size={16} aria-hidden="true" className="mt-0.5 shrink-0" /><span><b>Your first payouts are on hold until {etDate(money.hold.until)}.</b> VoxBooths holds a new shop’s payouts for a short time after its first sale. Your earnings are safe and are sent to your bank by Stripe after that date.</span></p>}
    <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
      {rows.map(({ key, label, detail, cents, icon: Icon, tone }) => <li key={key} data-payout={key} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
        <Icon size={18} aria-hidden="true" className={'mt-0.5 shrink-0 ' + (tone === 'warn' ? 'text-warn' : 'text-muted')} />
        <span className="min-w-0 flex-1"><b className={'block text-sm ' + (tone === 'warn' ? 'text-warn' : 'text-ink')}>{label}</b><small className="block text-xs leading-snug text-muted">{detail}</small></span>
        <strong className="shrink-0 text-sm font-bold tabular-nums text-ink">{formatCents(cents)}</strong>
      </li>)}
    </ul>
    <p className="m-0 mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted"><Hourglass size={14} aria-hidden="true" className="mt-0.5 shrink-0" /> After Stripe sends a payout, your bank usually shows it within 2 business days.</p>
  </Panel>
}
