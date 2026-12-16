'use client'
// My Shop Dashboard › Orders. Each card is one vendor order (the seller's part of a buyer's checkout).
// Status changes use PATCH /api/seller/orders/:id with { status, carrier, tracking }, as before;
// the API validates every transition and requires carrier + tracking before "shipped".
import { useEffect, useRef, useState } from 'react'
import { Download, MapPin, PenLine, Settings2, Truck } from 'lucide-react'
import { SELLER_ORDER_COLUMNS, csvFileName, downloadCsv, toCsv } from '../lib/csv'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, EMPTY_CTA, EmptyState, FormAlert, statusLabel } from '../components/ui'
import { SELLER_ORDER_ERRORS, explainError } from '../lib/apiErrors'
import { Media } from '../components/Cards'
import { addBusinessDays, formatCents, formatDate, processingLabel } from '../lib/format'
import { href } from '../lib/router'
import { Field, PageHeader, Panel, StatusPill, inputClass } from './ui'
import { OrderLabel, type LabelSetup } from './OrderLabel'

const OPEN = ['awaiting_shipment', 'preparing_pickup', 'ready_for_pickup']
const NEXT: Record<string, [string, string][]> = {
  awaiting_shipment: [['shipped', 'Mark as shipped'], ['cancelled', 'Cancel order']],
  shipped: [['delivered', 'Mark as delivered']],
  preparing_pickup: [['ready_for_pickup', 'Ready for pickup'], ['cancelled', 'Cancel order']],
  ready_for_pickup: [['picked_up', 'Mark as picked up']],
}
const FILTERS: [string, string, (o: any) => boolean][] = [
  ['open', 'To fulfill', (o) => OPEN.includes(o.status)],
  ['shipped', 'Shipped', (o) => o.status === 'shipped'],
  ['done', 'Completed', (o) => !OPEN.includes(o.status) && o.status !== 'shipped'],
  ['all', 'All', () => true],
]
const EMAILED = new Set(['shipped', 'ready_for_pickup', 'cancelled'])

export function SellerOrders() {
  const res = useResource<any[]>(() => api.seller.orders(), [])
  // Shipping labels need the shop's Shippo setup; without it (or on an error) orders work as before.
  const setupRes = useResource<LabelSetup | null>(() => api.seller.shippingSetup().catch(() => null), [])
  const [filter, setFilter] = useState('open')
  const [notice, setNotice] = useState('')
  return <div className="flex flex-col gap-5">
    <PageHeader title="Orders" description="Your part of each buyer’s order. Ship it or hand it over, add tracking, and keep the buyer updated."
      actions={<a href={href('/studio/shipping')} className="vbx-btn-outline min-h-12"><Settings2 size={16} aria-hidden="true" /> Shipping settings</a>} />
    <Async resource={res} skeleton="list">{(list) => {
      const counts = Object.fromEntries(FILTERS.map(([k, , t]) => [k, list.filter(t).length]))
      const shown = list.filter(FILTERS.find(([k]) => k === filter)![2])
      return <>
        <div role="group" aria-label="Filter orders" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
          {FILTERS.map(([k, label]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => { setFilter(k); setNotice('') }} className="vbx-chip shrink-0">{label}<span className="text-xs font-medium opacity-75">{counts[k]}</span></button>)}
        </div>
        {shown.length > 0 && <div className="flex justify-end"><button type="button" className="vbx-btn-outline min-h-12" onClick={() => downloadCsv(csvFileName('orders'), toCsv(shown, SELLER_ORDER_COLUMNS))}><Download size={16} aria-hidden="true" /> Download CSV</button></div>}
        <p role="status" className={'m-0 rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success ' + (notice ? '' : 'sr-only')}>{notice}</p>
        {shown.length
          ? <div className="flex flex-col gap-4">{shown.map((o) => <OrderCard key={o.id + ':' + (o.shipment?.id || '')} order={o} labelSetup={setupRes.data ?? null} onSettled={(label) => { res.reload(); setNotice(label) }} onChange={(u, label) => { res.setData((l) => (l || []).map((x) => (x.id === u.id ? { ...x, ...u } : x))); setNotice(label) }} />)}</div>
          : <Panel>{list.length
            ? <EmptyState compact icon={Truck} title={filter === 'open' ? 'Nothing to fulfill right now' : 'No orders here yet'} body="Try another filter." />
            : <EmptyState compact icon={Truck} title="No orders yet" body="New orders appear here as soon as a buyer pays. Add more products or share Your Booth to get your first sale." cta={EMPTY_CTA.dashboardProducts} />}</Panel>}
      </>
    }}</Async>
  </div>
}

function OrderCard({ order: o, labelSetup, onChange, onSettled }: { order: any; labelSetup: LabelSetup | null; onChange: (u: any, notice: string) => void; onSettled: (notice: string) => void }) {
  const [carrier, setCarrier] = useState(o.carrier || ''), [tracking, setTracking] = useState(o.tracking || '')
  const [state, setState] = useState<{ busy: boolean; error: any }>({ busy: false, error: null })
  const [confirmCancel, setConfirmCancel] = useState(false)
  const errs = fieldErrors(state.error)
  const pickup = o.delivery === 'pickup'
  // Deadline only while the maker still has work to do (not once it is ready for pickup).
  const shipBy = ['awaiting_shipment', 'preparing_pickup'].includes(o.status) && o.processingDays ? formatDate(addBusinessDays(o.createdAt, o.processingDays[1]).toISOString(), { month: 'short', day: 'numeric' }) : null
  const act = async (status?: string) => {
    setState({ busy: true, error: null }); setConfirmCancel(false)
    try {
      const u = await api.seller.updateOrder(o.id, { status, carrier, tracking })
      setState({ busy: false, error: null })
      onChange(u, status === 'cancelled' ? `${o.id} is cancelled. The buyer was refunded and emailed.`
        : status ? `${o.id} is now ${statusLabel(status).toLowerCase()}.${EMAILED.has(status) ? ' The buyer was emailed.' : ''}` : `Tracking for ${o.id} updated.`)
    } catch (error: any) {
      // A 502 here means the status change was saved but the seller transfer still needs to be confirmed with Stripe.
      if (status && error?.code === 'TRANSFER_REQUIRES_RECONCILIATION' && error.status === 502) {
        setState({ busy: false, error: null })
        return onSettled(`${o.id} is now ${statusLabel(status).toLowerCase()}. Your payout for it still needs to be confirmed with Stripe; VoxBooths will take care of it.`)
      }
      setState({ busy: false, error: explainError(error, SELLER_ORDER_ERRORS) })
    }
  }
  const actions = NEXT[o.status] || []
  const canTrack = !pickup && ['awaiting_shipment', 'shipped'].includes(o.status)

  return <article className="rounded-2xl border border-line bg-surface" aria-labelledby={`order-${o.id}`}>
    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-3.5 md:px-5">
      <div className="min-w-0">
        <h2 id={`order-${o.id}`} className="m-0 font-sans text-[15px] font-semibold tracking-normal text-ink">{o.id}</h2>
        <p className="m-0 mt-0.5 text-[13px] text-muted">Placed {formatDate(o.createdAt)} · {pickup ? 'Local pickup' : 'Ship to buyer'}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {shipBy && <span className="text-[13px] font-semibold text-ink">{pickup ? 'Have ready' : 'Ship'} within {processingLabel(o.processingDays)} · by {shipBy}</span>}
        <StatusPill status={o.status} />
      </div>
    </header>

    <div className="grid gap-5 px-4 py-4 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] md:px-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,.9fr)]">
      <div className="min-w-0">
        <h3 className="sr-only">Items</h3>
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {o.items.map((l: any, i: number) => <li key={l.productId + i} className="flex gap-3">
            <Media className="size-14 shrink-0 overflow-hidden rounded-lg bg-photo" src={l.image} alt="" />
            <div className="min-w-0 flex-1">
              <b className="block text-sm text-ink">{l.title}</b>
              <small className="block text-[13px] text-muted">{[l.variant, `Qty ${l.quantity}`].filter(Boolean).join(' · ')}{l.lineCents != null ? ` · ${formatCents(l.lineCents)}` : ''}</small>
              {l.personalization && <p className="m-0 mt-1.5 flex items-start gap-1.5 rounded-lg bg-warn-wash px-2.5 py-1.5 text-[13px] text-warn"><PenLine size={14} aria-hidden="true" className="mt-0.5 shrink-0" /><span>Personalization: <b className="font-semibold text-ink">“{l.personalization}”</b></span></p>}
            </div>
          </li>)}
        </ul>
      </div>

      <div className="min-w-0 text-sm">
        <h3 className="m-0 mb-1.5 font-sans text-xs font-bold uppercase tracking-[.08em] text-muted">{pickup ? 'Local pickup' : 'Ship to'}</h3>
        {pickup ? <p className="m-0 leading-relaxed text-ink">{o.buyer?.name}<br /><span className="break-all text-muted">{o.buyer?.email}</span><br /><span className="flex items-center gap-1 text-muted"><MapPin size={13} aria-hidden="true" /> Message the buyer a pickup time and place.</span></p>
          : o.shipTo ? <address className="not-italic leading-relaxed text-ink">{o.shipTo.name}<br />{o.shipTo.line1}{o.shipTo.line2 ? <><br />{o.shipTo.line2}</> : null}<br />{o.shipTo.city}, {o.shipTo.state} {o.shipTo.zip}</address>
          : <p className="m-0 text-muted">No shipping address on file.</p>}
        {o.tracking && <p className="m-0 mt-2 text-[13px] text-muted"><Truck size={13} aria-hidden="true" className="mr-1 inline" />{o.carrier} · <span className="break-all">{o.tracking}</span></p>}
      </div>

      <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 self-start rounded-xl bg-canvas p-3.5 text-sm md:col-span-2 md:max-w-sm lg:col-span-1 lg:max-w-none">
        <dt className="text-muted">Items</dt><dd className="m-0 text-right tabular-nums">{formatCents(o.subtotalCents)}</dd>
        <dt className="text-muted">Shipping</dt><dd className="m-0 text-right tabular-nums">{formatCents(o.shippingCents)}</dd>
        <dt className="text-muted">Platform fee</dt><dd className="m-0 text-right tabular-nums">−{formatCents(o.platformFeeCents)}</dd>
        {o.labelCostCents > 0 && <><dt className="text-muted">Shipping label</dt><dd className="m-0 text-right tabular-nums">−{formatCents(o.labelCostCents)}</dd></>}
        <dt className="border-t border-line pt-1.5 font-semibold text-ink">You earn</dt><dd className="m-0 border-t border-line pt-1.5 text-right font-bold tabular-nums text-ink">{formatCents(o.payoutCents - (o.labelCostCents || 0))}</dd>
      </dl>
    </div>

    {(actions.length > 0 || canTrack || o.shipment) && <div className="flex flex-col gap-3 border-t border-line px-4 py-4 md:px-5">
      <OrderLabel order={o} setup={labelSetup} onChange={onChange} />
      {canTrack && <div className="grid gap-3 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)]">
        <Field label="Carrier">{(a) => <select id={a.id} className={inputClass} value={carrier} onChange={(e) => setCarrier(e.target.value)}><option value="">Choose</option><option>USPS</option><option>UPS</option><option>FedEx</option></select>}</Field>
        <Field label="Tracking number" error={errs.tracking}>{(a) => <input id={a.id} className={inputClass} value={tracking} onChange={(e) => setTracking(e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
      </div>}
      {state.error && !errs.tracking && <FormAlert error={state.error} />}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {actions.filter(([s]) => s !== 'cancelled').map(([s, l]) => <button key={s} type="button" className="vbx-btn" disabled={state.busy} onClick={() => act(s)}>{state.busy ? 'Saving…' : l}</button>)}
        {o.status === 'shipped' && <button type="button" className="vbx-btn-outline min-h-12" disabled={state.busy} onClick={() => act(undefined)}>Update tracking</button>}
        {actions.some(([s]) => s === 'cancelled') && <button type="button" className="vbx-btn-outline min-h-12 text-danger hover:border-danger hover:text-danger sm:ml-auto" disabled={state.busy} onClick={() => setConfirmCancel(true)}>Cancel order</button>}
      </div>
    </div>}
    {confirmCancel && <CancelDialog id={o.id} onKeep={() => setConfirmCancel(false)} onCancel={() => act('cancelled')} />}
  </article>
}

/** Cancelling can’t be undone, so it asks first. Focus starts on the safe choice. */
function CancelDialog({ id, onKeep, onCancel }: { id: string; onKeep: () => void; onCancel: () => void }) {
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    keep.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onKeep() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onKeep])
  return <div className="vb-dialog-backdrop fixed inset-0 z-50 grid place-items-center bg-scrim p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onKeep() }}>
    <section role="alertdialog" aria-modal="true" aria-labelledby={`cancel-${id}`} aria-describedby={`cancel-${id}-d`} className="vb-dialog w-full max-w-md rounded-2xl bg-surface p-5 shadow-[0_20px_50px_rgba(16,36,72,.25)]">
      <h2 id={`cancel-${id}`} className="m-0 font-sans text-lg font-bold tracking-normal text-ink">Cancel order {id}?</h2>
      <p id={`cancel-${id}-d`} className="m-0 mt-2 text-sm leading-relaxed text-muted">The buyer is refunded in full and notified by email, and the items go back into your stock. If the refund can’t be confirmed, the order stays open. This can’t be undone.</p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button ref={keep} type="button" className="vbx-btn-outline min-h-12" onClick={onKeep}>Keep order</button>
        <button type="button" className="vbx-btn border-danger bg-danger hover:border-danger hover:bg-danger-fill" onClick={onCancel}>Cancel order</button>
      </div>
    </section>
  </div>
}
