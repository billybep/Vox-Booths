'use client'
// Marketplace Admin › Orders & refunds. Reads GET /api/admin/orders?q= (orders:read; newest 200; q matches the order
// number or buyer email) and refunds one shop order at a time with POST /api/admin/orders/:id/refunds
// { vendorOrderId, amountCents, reason } (orders:refund). Totals, fees, payouts and refund limits come from the API.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronRight, Download, ExternalLink, Store, Truck } from 'lucide-react'
import { ADMIN_ORDER_COLUMNS, adminOrderRows, csvFileName, downloadCsv, toCsv } from '../lib/csv'
import { can, checkoutState, COMPLETED_VENDOR_STATUSES, OPEN_VENDOR_STATUSES } from '@voxbazaar/shared'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert, statusLabel } from '../components/ui'
import { Media } from '../components/Cards'
import { useSession } from '../state/session'
import { dollarsToCents, formatCents, formatDate } from '../lib/format'
import { href } from '../lib/router'
import { Field, MoneyInput, PageHeader, Panel, StatusPill, inputClass } from '../seller/ui'
import { ConfirmDialog, RequirePermission, SearchField, SidePanel } from './ui'
import { ADMIN_REFUND_ERRORS, explainError } from '../lib/apiErrors'

const REASONS = ['Item not received', 'Damaged in transit', 'Not as described', 'Seller cancelled', 'Goodwill']
const FILTERS: [string, string, (o: any) => boolean][] = [
  ['all', 'All', () => true],
  ['open', 'To fulfill', (o) => o.vendorOrders.some((v: any) => OPEN_VENDOR_STATUSES.includes(v.status))],
  ['shipped', 'Shipped', (o) => o.vendorOrders.some((v: any) => v.status === 'shipped')],
  ['completed', 'Completed', (o) => o.vendorOrders.length > 0 && o.vendorOrders.every((v: any) => COMPLETED_VENDOR_STATUSES.includes(v.status))],
  ['refunds', 'Refunds & cancellations', (o) => o.refunds.length > 0 || o.vendorOrders.some((v: any) => ['cancelled', 'refunded'].includes(v.status))],
  ['unpaid', 'Awaiting payment', (o) => o.payment?.status !== 'paid'],
]
const dateTime = { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' } as const

const refundedOn = (o: any, voId?: string) => o.refunds.filter((r: any) => !voId || r.vendorOrderId === voId).reduce((a: number, r: any) => a + r.amountCents, 0)
const voTotal = (v: any) => v.subtotalCents + v.shippingCents + v.taxCents
const needsReconciliation = (p: any) => !!(p?.reconciliationRequired || p?.refundReconciliationRequired)

/** Payment wording never presents a no-charge test order as a real card payment. */
function PaymentPill({ payment }: { payment: any }) {
  const state = checkoutState(payment)
  if (state === 'review') return <StatusPill status="review" label="Needs payment review" />
  if (state === 'expired') return <StatusPill status="expired" label="Checkout expired" />
  if (payment?.status === 'paid' && payment.provider !== 'stripe') return <StatusPill status="test" label="Test order · no charge" />
  const s = payment?.status || 'requires_payment'
  return <StatusPill status={s} label={PAYMENT_LABEL[s] || statusLabel(s)} />
}
const PAYMENT_LABEL: Record<string, string> = { paid: 'Paid', requires_payment: 'Awaiting payment', failed: 'Payment failed' }

export function AdminOrders() {
  return <RequirePermission perm="orders:read" section="Orders & refunds"><OrdersPage /></RequirePermission>
}

function OrdersPage() {
  const { user } = useSession()
  const canRefund = can(user, 'orders:refund')
  const [input, setInput] = useState(''), [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(input.trim()), 350); return () => clearTimeout(t) }, [input])
  const res = useResource<any[]>(() => api.admin.orders(q ? { q } : {}), [q])
  const [filter, setFilter] = useState('all')
  const [openId, setOpenId] = useState<string | null>(null)
  
  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Orders & refunds" description="Every buyer order with its shop orders. Refunds are issued per shop order, up to what that shop order still holds." />
    <Async resource={res} skeleton="list">{(list) => {
      const counts = Object.fromEntries(FILTERS.map(([k, , f]) => [k, list.filter(f).length]))
      const shown = list.filter(FILTERS.find(([k]) => k === filter)![2])
      const open = list.find((o) => o.id === openId)
      return <>
        <Panel>
          <div className="flex flex-col gap-3">
            <div role="group" aria-label="Filter orders" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
              {FILTERS.map(([k, l]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className="vbx-chip shrink-0">{l}<span className="text-xs font-medium opacity-75">{counts[k]}</span></button>)}
            </div>
            <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <SearchField label="Search orders" value={input} onChange={setInput} placeholder="Order number or buyer email" className="md:max-w-md" />
              {shown.length > 0 && <button type="button" className="vbx-btn-outline min-h-12" onClick={() => downloadCsv(csvFileName('marketplace-orders'), toCsv(adminOrderRows(shown), ADMIN_ORDER_COLUMNS))}><Download size={16} aria-hidden="true" /> Download CSV</button>}
            </div>
          </div>
          <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{res.loading ? 'Searching…' : `${shown.length} of ${list.length} orders${q ? ` matching “${q}”` : ''}${list.length >= 200 ? ' (newest 200)' : ''}`}</p>
          {shown.length === 0 ? <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">{q ? 'No orders match this search. Try the full order number or email.' : list.length ? 'No orders in this view.' : 'No orders yet. They appear here after checkout.'}</p> : <>
            <div className="mt-2 hidden overflow-x-auto lg:block">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">Orders</caption>
                <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
                  <th scope="col" className="py-2 pr-3 font-semibold">Order</th><th scope="col" className="py-2 pr-3 font-semibold">Buyer</th><th scope="col" className="py-2 pr-3 font-semibold">Shop orders</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Payment</th><th scope="col" className="py-2 pr-3 text-right font-semibold">Total</th><th scope="col" className="py-2"><span className="sr-only">Actions</span></th>
                </tr></thead>
                <tbody>{shown.map((o) => { const refunded = refundedOn(o); return <tr key={o.id} className="border-b border-line align-top last:border-0">
                  <td className="py-3 pr-3"><b className="block text-ink">{o.id}</b><small className="text-xs text-muted">{formatDate(o.createdAt)}</small></td>
                  <td className="py-3 pr-3"><span className="block text-ink">{o.contact?.fullName || '—'}</span><small className="text-xs text-muted">{o.buyerId ? 'Account' : 'Guest checkout'}</small></td>
                  <td className="py-3 pr-3"><ul className="m-0 flex list-none flex-col gap-1.5 p-0">{o.vendorOrders.map((v: any) => <li key={v.id} className="flex flex-wrap items-center gap-2"><span className="text-ink">{v.shop?.name}</span><StatusPill status={v.status} /></li>)}</ul></td>
                  <td className="py-3 pr-3"><PaymentPill payment={o.payment} />{needsReconciliation(o.payment) && <small className="mt-1 block text-xs font-semibold text-warn">Needs reconciliation</small>}</td>
                  <td className="whitespace-nowrap py-3 pr-3 text-right tabular-nums"><b className="text-ink">{formatCents(o.totalCents)}</b>{refunded > 0 && <small className="block text-xs text-danger">−{formatCents(refunded)} refunded</small>}</td>
                  <td className="py-3 text-right"><button type="button" className="vbx-btn-outline min-h-10" onClick={() => setOpenId(o.id)}>View<span className="sr-only"> order {o.id}</span></button></td>
                </tr> })}</tbody>
              </table>
            </div>
            <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0 lg:hidden">
              {shown.map((o) => { const refunded = refundedOn(o); return <li key={o.id}>
                <button type="button" onClick={() => setOpenId(o.id)} className="btn-reset flex w-full items-start gap-3 rounded-xl border border-line bg-surface p-3.5 text-left hover:border-vb-blue">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3"><b className="text-ink">{o.id}</b><b className="tabular-nums text-ink">{formatCents(o.totalCents)}</b></span>
                    <small className="block text-xs text-muted">{formatDate(o.createdAt)} · {o.contact?.fullName || 'Buyer'} · {o.vendorOrders.length} {o.vendorOrders.length === 1 ? 'shop' : 'shops'}{refunded > 0 && <> · <span className="whitespace-nowrap">−{formatCents(refunded)} refunded</span></>}</small>
                    <span className="mt-2 flex flex-wrap gap-1.5"><PaymentPill payment={o.payment} />{o.vendorOrders.map((v: any) => <StatusPill key={v.id} status={v.status} label={`${v.shop?.name}: ${statusLabel(v.status)}`} />)}</span>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
                </button>
              </li> })}
            </ul>
          </>}
        </Panel>
        {open && <OrderPanel order={open} canRefund={canRefund} onClose={() => setOpenId(null)} onRefunded={() => res.reload()} />}
      </>
    }}</Async>
  </div>
}

function Row({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return <div className={'flex justify-between gap-3 py-1 ' + (strong ? 'border-t border-line pt-2 font-bold text-ink' : '')}><dt className={strong ? '' : 'text-muted'}>{label}</dt><dd className="m-0 text-right tabular-nums">{children}</dd></div>
}

function OrderPanel({ order: o, canRefund, onClose, onRefunded }: { order: any; canRefund: boolean; onClose: () => void; onRefunded: () => void }) {
  const [refund, setRefund] = useState<any>(null)
  const [msg, setMsg] = useState('')
  // The Refund button can disappear after a full refund, so focus moves to the result message.
  const msgRef = useRef<HTMLParagraphElement>(null)
  const refunded = refundedOn(o)
  const ships = o.vendorOrders.some((v: any) => v.delivery !== 'pickup') && o.address?.line1
  const paid = o.payment?.status === 'paid'
  return <SidePanel title={`Order ${o.id}`} subtitle={`Placed ${formatDate(o.createdAt, dateTime)} · ${o.vendorOrders.length} ${o.vendorOrders.length === 1 ? 'shop' : 'shops'}`} onClose={onClose}>
    <div className="flex flex-col gap-5 text-sm">
      {msg && <p ref={msgRef} tabIndex={-1} role="status" className="m-0 outline-offset-2 rounded-xl bg-success-wash px-4 py-3 font-semibold text-success">{msg}</p>}
      <section aria-labelledby="op-pay">
        <h3 id="op-pay" className="m-0 mb-2 font-sans text-[13px] font-bold uppercase tracking-[.08em] text-muted">Payment</h3>
        <div className="flex flex-wrap items-center gap-2"><PaymentPill payment={o.payment} />{o.payment?.paidAt && <span className="text-muted">on {formatDate(o.payment.paidAt, dateTime)}</span>}</div>
        {paid && o.payment.provider !== 'stripe' && <p className="m-0 mt-2 text-xs text-muted">Placed while payments weren’t configured, so no card was charged.</p>}
        {needsReconciliation(o.payment) && <p className="m-0 mt-2 flex gap-2 rounded-xl bg-warn-wash px-3 py-2.5 text-xs font-semibold text-warn"><AlertTriangle size={15} aria-hidden="true" className="mt-px shrink-0" />The payment provider’s result for this order needs reconciliation. Refunds may be blocked until it’s resolved.</p>}
        <dl className="m-0 mt-3">
          <Row label="Items">{formatCents(o.itemsCents)}</Row><Row label="Shipping">{formatCents(o.shippingCents)}</Row><Row label="Sales tax">{formatCents(o.taxCents)}</Row>
          <Row label="Order total" strong>{formatCents(o.totalCents)}</Row>
          {refunded > 0 && <Row label="Refunded"><span className="text-danger">−{formatCents(refunded)}</span></Row>}
        </dl>
      </section>

      <section aria-labelledby="op-buyer">
        <h3 id="op-buyer" className="m-0 mb-2 font-sans text-[13px] font-bold uppercase tracking-[.08em] text-muted">Buyer</h3>
        <p className="m-0 font-semibold text-ink">{o.contact?.fullName}</p>
        {o.email && <a href={`mailto:${o.email}`} className="break-all text-vb-link underline">{o.email}</a>}
        {o.contact?.phone && <p className="m-0 text-muted">{o.contact.phone}</p>}
        <p className="m-0 mt-1 text-xs text-muted">{o.buyerId ? 'Signed-in account' : 'Guest checkout'}</p>
        {ships && <details className="mt-2 rounded-xl border border-line px-3 py-2">
          <summary className="flex min-h-9 cursor-pointer items-center font-semibold text-ink">Shipping address</summary>
          <address className="pb-1 not-italic text-ink-soft">{o.address.line1}{o.address.line2 && <><br />{o.address.line2}</>}<br />{o.address.city}, {o.address.state} {o.address.zip}</address>
        </details>}
      </section>

      <section aria-labelledby="op-shops">
        <h3 id="op-shops" className="m-0 mb-2 font-sans text-[13px] font-bold uppercase tracking-[.08em] text-muted">Shop orders</h3>
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {o.vendorOrders.map((v: any) => {
            const done = refundedOn(o, v.id), remaining = voTotal(v) - done
            const refunds = o.refunds.filter((r: any) => r.vendorOrderId === v.id)
            return <li key={v.id} className="rounded-xl border border-line p-3.5">
              <div className="flex items-start gap-3">
                {v.shop?.logo ? <Media className="size-10 shrink-0 overflow-hidden rounded-lg bg-photo" src={v.shop.logo} alt="" /> : <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-vb-wash text-vb-blue-text"><Store size={18} aria-hidden="true" /></span>}
                <div className="min-w-0 flex-1">
                  <a href={href('/shop/' + v.shop?.slug)} target="_blank" rel="noopener" className="inline-flex min-h-6 items-center gap-1 font-semibold text-ink no-underline hover:text-vb-link hover:underline">{v.shop?.name}<ExternalLink size={12} aria-hidden="true" /></a>
                  <small className="block text-xs text-muted">{v.shop?.city}, {v.shop?.state} · {v.id}</small>
                </div>
                <StatusPill status={v.status} />
              </div>
              <p className="m-0 mt-2.5 flex items-start gap-2 text-ink-soft">{v.delivery === 'pickup' ? <><Store size={15} aria-hidden="true" className="mt-0.5 shrink-0" />Local pickup</> : <><Truck size={15} aria-hidden="true" className="mt-0.5 shrink-0" />{v.tracking ? <span>Shipped with {v.carrier} · <span className="break-all">{v.tracking}</span></span> : 'Shipping · no tracking yet'}</>}</p>
              <ul className="m-0 mt-2.5 flex list-none flex-col gap-1.5 border-t border-line p-0 pt-2.5">
                {(v.items || []).map((it: any, i: number) => <li key={i} className="flex justify-between gap-3">
                  <span className="min-w-0"><span className="text-ink">{it.quantity} × {it.title}</span>{it.variant && <small className="block text-xs text-muted">{it.variant}</small>}{it.personalization && <small className="block text-xs text-muted">Personalization: {it.personalization}</small>}</span>
                  <span className="shrink-0 tabular-nums">{formatCents(it.lineCents)}</span>
                </li>)}
              </ul>
              <dl className="m-0 mt-2 border-t border-line pt-2">
                <Row label="Subtotal">{formatCents(v.subtotalCents)}</Row><Row label="Shipping">{formatCents(v.shippingCents)}</Row><Row label="Sales tax">{formatCents(v.taxCents)}</Row>
                <Row label="Platform fee">{formatCents(v.platformFeeCents)}</Row><Row label="Seller payout">{formatCents(v.payoutCents)}</Row>
              </dl>
              {refunds.length > 0 && <ul className="m-0 mt-2 flex list-none flex-col gap-1 rounded-lg bg-danger-wash p-2.5 text-xs text-danger">
                {refunds.map((r: any) => <li key={r.id}><b>−{formatCents(r.amountCents)}</b> · {r.reason} · {formatDate(r.at)}</li>)}
              </ul>}
              {(v.history || []).length > 0 && <details className="mt-2">
                <summary className="flex min-h-9 cursor-pointer items-center text-xs font-semibold text-ink-soft">Status history ({v.history.length})</summary>
                <ol className="m-0 flex list-none flex-col gap-1 border-l-2 border-line py-1 pl-3 text-xs">
                  {v.history.map((h: any, i: number) => <li key={i}><b className="text-ink">{statusLabel(h.status)}</b> <span className="text-muted">· {formatDate(h.at, dateTime)}</span></li>)}
                </ol>
              </details>}
              {canRefund && paid && remaining > 0 && v.status !== 'refunded' && <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <small className="text-xs text-muted">{formatCents(remaining)} refundable</small>
                <button type="button" className="vbx-btn-outline min-h-10 text-danger hover:border-danger hover:text-danger" onClick={() => setRefund({ v, remaining })}>Refund<span className="sr-only"> {v.shop?.name} shop order</span></button>
              </div>}
            </li>
          })}
        </ul>
        <p className="m-0 mt-3 text-xs leading-relaxed text-muted">Sellers cancel unshipped shop orders from My Shop Dashboard, which refunds the buyer in full. {canRefund ? 'Use Refund for anything else.' : 'Your role can view orders but not issue refunds.'}</p>
      </section>
    </div>
    {refund && <RefundDialog order={o} vo={refund.v} max={refund.remaining} onFlagged={onRefunded} onClose={() => setRefund(null)} onDone={(text) => { setRefund(null); setMsg(text); onRefunded(); setTimeout(() => msgRef.current?.focus(), 60) }} />}
  </SidePanel>
}

function RefundDialog({ order, vo, max, onClose, onDone, onFlagged }: { order: any; vo: any; max: number; onClose: () => void; onDone: (msg: string) => void; onFlagged: () => void }) {
  const [amount, setAmount] = useState((max / 100).toFixed(2)), [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const errs = fieldErrors(error)
  const cents = dollarsToCents(amount)
  const stripe = order.payment?.provider === 'stripe'
  const confirm = async () => {
    if (!reason) return setError({ message: 'Choose a reason.', details: [{ field: 'reason', message: 'Choose a reason for the refund' }] })
    setBusy(true); setError(null)
    try {
      await api.admin.refund(order.id, { vendorOrderId: vo.id, amountCents: cents, reason })
      onDone(`${stripe ? 'Refunded' : 'Recorded a refund of'} ${formatCents(cents)} on ${vo.id}. The buyer was emailed.`)
    } catch (e: any) {
      setError(explainError(e, ADMIN_REFUND_ERRORS)); setBusy(false)
      if (e?.code === 'REFUND_REQUIRES_RECONCILIATION') onFlagged() // the order is now flagged; show that behind the dialog
    }
  }
  return <ConfirmDialog title={`Refund ${vo.shop?.name}?`} onClose={onClose}
    actions={<><button type="button" className="vbx-btn-outline min-h-12" onClick={onClose} data-autofocus>Cancel</button>
      <button type="button" disabled={busy} onClick={confirm} className="vbx-btn border-danger bg-danger hover:border-danger hover:bg-danger-fill">{busy ? 'Refunding…' : cents > 0 ? `Refund ${formatCents(cents)}` : 'Refund'}</button></>}>
    <p className="m-0">Shop order {vo.id} · up to <b className="text-ink">{formatCents(max)}</b> can be refunded. Refunding the full amount marks it Refunded.</p>
    <div className="mt-3 grid gap-3 text-left">
      <Field label="Amount (USD)" error={errs.amountCents}>{({ id, describedBy, invalid }) => <MoneyInput id={id} value={amount} onChange={(v) => { setAmount(v); setError(null) }} describedBy={describedBy} invalid={invalid} />}</Field>
      <Field label="Reason" error={errs.reason}>{({ id, describedBy, invalid }) => <select id={id} value={reason} onChange={(e) => { setReason(e.target.value); setError(null) }} aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass}>
        <option value="">Choose a reason</option>{REASONS.map((r) => <option key={r}>{r}</option>)}
      </select>}</Field>
    </div>
    <p className="m-0 mt-3 text-xs">{stripe ? 'Stripe returns the money to the buyer’s original payment method; it can take 5–10 business days to appear.' : 'This order was placed without a card charge (test mode), so the refund is recorded but no money moves.'}</p>
    {error && !Object.keys(errs).length && <div className="mt-3"><FormAlert error={error} /></div>}
  </ConfirmDialog>
}
