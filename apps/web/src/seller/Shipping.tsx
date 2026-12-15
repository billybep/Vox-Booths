'use client'
// My Shop Dashboard › Shipping & pickup. PUT /api/seller/shipping body is unchanged:
// { flatRateCents, freeOverCents | null, pickup, processingDays: [min, max] }.
import { useRef, useState, type FormEvent } from 'react'
import { Clock3, MapPin, Truck } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { centsToDollars, dollarsToCents, formatCents, processingLabel } from '../lib/format'
import { href } from '../lib/router'
import { CheckRow, Field, MoneyInput, PageHeader, Panel, inputClass } from './ui'
import { ShippingLabels } from './ShippingLabels'

export function SellerShipping() {
  const res = useResource<any>(() => Promise.all([api.seller.shipping(), api.seller.shop()]).then(([shipping, shop]) => ({ shipping, shop })), [])
  return <div className="flex flex-col gap-5">
    <PageHeader title="Shipping & pickup" description="Rates are charged once per order from your shop, no matter what else the buyer has in their bag." />
    <Async resource={res} skeleton="list">{(d) => <ShippingForm initial={d.shipping} shop={d.shop} />}</Async>
    <ShippingLabels />
  </div>
}

function ShippingForm({ initial, shop }: { initial: any; shop: any }) {
  const [f, setF] = useState({ flat: centsToDollars(initial.flatRateCents), freeOn: initial.freeOverCents != null, freeOver: initial.freeOverCents != null ? centsToDollars(initial.freeOverCents) : '50.00', pickup: !!initial.pickup, min: String(initial.processingDays[0]), max: String(initial.processingDays[1]) })
  const [state, setState] = useState<{ busy: boolean; error: any; saved: boolean }>({ busy: false, error: null, saved: false })
  const formRef = useRef<HTMLFormElement>(null)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => { setF((x) => ({ ...x, [k]: v })); setState((s) => (s.saved ? { ...s, saved: false } : s)) }
  const errs = fieldErrors(state.error)
  const submit = async (e?: FormEvent) => {
    e?.preventDefault(); setState({ busy: true, error: null, saved: false })
    try {
      await api.seller.updateShipping({ flatRateCents: dollarsToCents(f.flat), freeOverCents: f.freeOn ? dollarsToCents(f.freeOver) : null, pickup: f.pickup, processingDays: [Number(f.min), Number(f.max)] })
      setState({ busy: false, error: null, saved: true })
    } catch (error) {
      setState({ busy: false, error, saved: false })
      setTimeout(() => (formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') || document.getElementById('shipping-alert'))?.focus(), 30)
    }
  }
  // Preview mirrors how product pages and the booth describe these settings (display only).
  const flatCents = dollarsToCents(f.flat), freeCents = f.freeOn ? dollarsToCents(f.freeOver) : null
  const min = Number(f.min), max = Number(f.max)
  const procOk = min >= 1 && max >= min && max <= 60
  const rateText = flatCents === 0 ? 'Free shipping on every order' : `${formatCents(flatCents)} per order from this shop${freeCents != null ? `, free over ${formatCents(freeCents)}` : ''}`

  return <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-5 pb-24 lg:pb-0">
    {state.saved && <div role="status" className="rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success">Shipping settings saved. New orders use them right away.</div>}
    {state.error && <div id="shipping-alert" tabIndex={-1}><FormAlert error={Object.keys(errs).length ? { message: 'Please fix the highlighted fields.' } : state.error} /></div>}

    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
      <div className="flex min-w-0 flex-col gap-5">
        <Panel title="Processing time">
          <p className="m-0 mb-4 text-sm leading-relaxed text-muted">How long you need to make or pack an order before it ships. Buyers see this on every product, and products can override it.</p>
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <Field label="Minimum (business days)" error={errs.processingDays}>{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.min} onChange={(e) => set('min', e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
            <Field label="Maximum (business days)">{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.max} onChange={(e) => set('max', e.target.value)} aria-invalid={!!errs.processingDays || undefined} />}</Field>
          </div>
          <small className="mt-2 block text-xs text-muted">Between 1 and 60 days; the maximum can’t be less than the minimum.</small>
        </Panel>

        <Panel title="Shipping rate">
          <div className="grid gap-4">
            <Field label="Flat rate per order" error={errs.flatRateCents} hint="Enter 0.00 to offer free shipping on every order." className="sm:max-w-xs">{(a) =>
              <MoneyInput id={a.id} value={f.flat} onChange={(v) => set('flat', v)} describedBy={a.describedBy} invalid={a.invalid} />}</Field>
            <CheckRow checked={f.freeOn} onChange={(v) => set('freeOn', v)} label="Free shipping over an order amount" hint="Encourages buyers to add one more item." />
            {f.freeOn && <Field label="Free shipping on orders over" error={errs.freeOverCents} className="sm:max-w-xs">{(a) =>
              <MoneyInput id={a.id} value={f.freeOver} onChange={(v) => set('freeOver', v)} describedBy={a.describedBy} invalid={a.invalid} />}</Field>}
          </div>
        </Panel>

        <Panel title="Local pickup">
          <CheckRow checked={f.pickup} onChange={(v) => set('pickup', v)} label={`Offer free local pickup in ${shop.city}`} hint="Buyers choose pickup at checkout. You message them a time and place; your address is never shown." />
        </Panel>

      </div>

      <div className="flex min-w-0 flex-col gap-5">
        <Panel title="What buyers see">
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            <li className="flex gap-3 py-3 first:pt-0"><Clock3 size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" /><span><b className="block text-sm text-ink">Ready to ship in {procOk ? processingLabel([min, max]) : '…'}</b><small className="text-xs text-muted">Unless a product sets its own time</small></span></li>
            <li className="flex gap-3 py-3"><Truck size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" /><span><b className="block text-sm text-ink">Ships from {shop.city}, {shop.state}</b><small className="text-xs text-muted">{rateText}</small></span></li>
            <li className="flex gap-3 py-3 last:pb-0"><MapPin size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" /><span><b className="block text-sm text-ink">Local pickup</b><small className="text-xs text-muted">{f.pickup ? `Free pickup in ${shop.city}` : 'Not offered'}</small></span></li>
          </ul>
        </Panel>
        <Panel title="Ships from">
          <p className="m-0 text-sm text-ink">{shop.city}, {shop.stateName || shop.state}</p>
          <p className="m-0 mt-1 text-xs leading-relaxed text-muted">Shown at city level. Change it in <a className="font-semibold text-vb-link underline" href={href('/studio/booth')}>Your Booth</a>.</p>
          <button className="vbx-btn mt-4 hidden w-full lg:inline-flex" type="submit" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save shipping'}</button>
        </Panel>
      </div>
    </div>

    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface px-4 py-3 pb-[calc(12px+env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(16,36,72,.08)] lg:hidden">
      <div className="mx-auto flex max-w-[720px] items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-sm text-muted" aria-hidden="true">{state.saved ? 'Saved' : 'Applies to new orders'}</span>
        <button className="vbx-btn shrink-0" type="submit" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save shipping'}</button>
      </div>
    </div>
  </form>
}
