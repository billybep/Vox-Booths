'use client'
// My Shop Dashboard › Orders › Shipping label (Shippo, apps/api/src/routes/labels.ts). The seller picks a package,
// gets current rates, sees what the label leaves of their payout and buys it. The API stores each rate and decides the
// cost; this page only shows amounts and sends the chosen rate id back. The label PDF is fetched through the API.
import { useState } from 'react'
import { FileDown, Package, Tag, XCircle } from 'lucide-react'
import { api } from '../api'
import { FormAlert } from '../components/ui'
import { explainError } from '../lib/apiErrors'
import { formatCents } from '../lib/format'
import { href } from '../lib/router'
import { Field, inputClass } from './ui'

export type LabelSetup = { available: boolean; parcelPresets: { id: string; name: string; lengthTenthsIn: number; widthTenthsIn: number; heightTenthsIn: number; weightOz: number }[]; defaultParcelPresetId: string | null; shipFrom: unknown }

const LABEL_ERRORS = {
  SHIPPING_PROVIDER_ERROR: 'The shipping service didn’t answer. Please try again in a moment.',
  LABEL_RATE_EXPIRED: 'These rates have expired. Get rates again to see current prices.',
}
const inches = (t: number) => (t / 10).toFixed(t % 10 ? 1 : 0)
const presetLabel = (p: LabelSetup['parcelPresets'][number]) => `${p.name} · ${inches(p.lengthTenthsIn)}×${inches(p.widthTenthsIn)}×${inches(p.heightTenthsIn)} in · ${p.weightOz >= 16 ? `${Math.floor(p.weightOz / 16)} lb ${p.weightOz % 16 ? `${p.weightOz % 16} oz` : ''}`.trim() : `${p.weightOz} oz`}`
const SHIPMENT_STATUS: Record<string, string> = {
  label_purchased: 'Label ready', in_transit: 'In transit', delivered: 'Delivered', returned: 'Returned to you', failure: 'Delivery problem', void_requested: 'Void requested', voided: 'Voided',
}

/** Opens the label PDF in a new tab (or downloads it where a tab can't open). */
async function openPdf(shipmentId: string) {
  const blob = await api.seller.labelPdf(shipmentId)
  const url = URL.createObjectURL(blob)
  const w = window.open(url, '_blank', 'noopener')
  if (!w) { const a = document.createElement('a'); a.href = url; a.download = `label-${shipmentId}.pdf`; document.body.appendChild(a); a.click(); a.remove() }
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function OrderLabel({ order: o, setup, onChange }: { order: any; setup: LabelSetup | null; onChange: (u: any, notice: string) => void }) {
  const s = o.shipment
  const [open, setOpen] = useState(false)
  // The setup can arrive after this card first renders, so the default package is read at render time.
  const [picked, setPreset] = useState('')
  const preset = picked && setup?.parcelPresets.some((p) => p.id === picked) ? picked : setup?.defaultParcelPresetId || setup?.parcelPresets[0]?.id || ''
  const [quote, setQuote] = useState<any>(null)
  const [rateId, setRateId] = useState('')
  const [state, setState] = useState<{ busy: string; error: any }>({ busy: '', error: null })
  const run = async (what: string, fn: () => Promise<void>) => {
    setState({ busy: what, error: null })
    try { await fn(); setState({ busy: '', error: null }) } catch (error) { setState({ busy: '', error: explainError(error, LABEL_ERRORS) }) }
  }

  if (s) {
    const printable = !['void_requested', 'voided'].includes(s.status)
    return <section aria-label="Shipping label" className="flex flex-col gap-2 rounded-xl border border-line p-3.5 text-sm">
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-ink"><Tag size={15} aria-hidden="true" /><b>{s.carrier} {s.service}</b><span className="text-muted">· {SHIPMENT_STATUS[s.status] || s.status} · label {formatCents(s.labelCostCents)}</span></p>
      <p className="m-0 break-all text-[13px] text-muted">Tracking {s.trackingUrl ? <a href={s.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline">{s.trackingNumber}</a> : s.trackingNumber}</p>
      {s.status === 'void_requested' && <p className="m-0 text-[13px] text-muted">Waiting for the carrier to confirm the void. The label cost comes back to your payout once it does.</p>}
      {state.error && <FormAlert error={state.error} />}
      <div className="flex flex-col gap-2 sm:flex-row">
        {printable && <button type="button" className="vbx-btn" disabled={!!state.busy} onClick={() => run('print', () => openPdf(s.id))}><FileDown size={16} aria-hidden="true" /> {state.busy === 'print' ? 'Opening…' : 'Print label (PDF)'}</button>}
        {s.status === 'label_purchased' && o.status === 'awaiting_shipment' && <button type="button" className="vbx-btn-outline min-h-12" disabled={!!state.busy}
          onClick={() => run('void', async () => {
            const u = await api.seller.voidLabel(s.id)
            onChange({ ...o, shipment: u.status === 'voided' ? null : u, labelCostCents: u.status === 'voided' ? o.labelCostCents - s.labelCostCents : o.labelCostCents },
              u.status === 'voided' ? `The label for ${o.id} is voided and ${formatCents(s.labelCostCents)} is back in your payout.` : `Void requested for the label of ${o.id}.`)
          })}><XCircle size={16} aria-hidden="true" /> {state.busy === 'void' ? 'Voiding…' : 'Void label'}</button>}
      </div>
    </section>
  }

  if (!setup?.available || o.delivery !== 'ship' || o.status !== 'awaiting_shipment' || !o.shipTo) return null
  if (!setup.shipFrom || !setup.parcelPresets.length) {
    return <p className="m-0 rounded-xl bg-canvas p-3.5 text-[13px] text-muted"><Package size={14} aria-hidden="true" className="mr-1 inline" />
      Buy shipping labels here once you add a ship-from address and a package size in <a href={href('/studio/shipping')} className="font-semibold text-vb-blue underline">Shipping settings</a>.</p>
  }
  if (!open) return <button type="button" className="vbx-btn-outline min-h-12 self-start" onClick={() => setOpen(true)}><Tag size={16} aria-hidden="true" /> Buy a shipping label</button>

  const chosen = quote?.rates.find((r: any) => r.rateId === rateId)
  return <section aria-label="Buy a shipping label" className="flex flex-col gap-3 rounded-xl border border-line p-3.5">
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <Field label="Package">{(a) => <select id={a.id} className={inputClass} value={preset} onChange={(e) => { setPreset(e.target.value); setQuote(null); setRateId('') }}>
        {setup.parcelPresets.map((p) => <option key={p.id} value={p.id}>{presetLabel(p)}</option>)}</select>}</Field>
      <button type="button" className="vbx-btn-outline min-h-12" disabled={!!state.busy || !preset}
        onClick={() => run('rates', async () => { const q = await api.seller.labelRates(o.id, { parcelPresetId: preset }); setQuote(q); setRateId(q.rates.find((r: any) => r.affordable)?.rateId || '') })}>
        {state.busy === 'rates' ? 'Getting rates…' : quote ? 'Refresh rates' : 'Get rates'}</button>
    </div>
    {quote && (quote.rates.length
      ? <fieldset className="m-0 border-0 p-0"><legend className="mb-2 text-sm font-semibold text-ink">Service</legend>
        <div className="grid gap-2">{quote.rates.map((r: any) => <label key={r.rateId} className={'flex min-h-12 items-center gap-3 rounded-lg border px-3 py-2 text-sm ' + (r.affordable ? 'cursor-pointer ' : 'opacity-60 ') + (r.rateId === rateId ? 'border-vb-blue' : 'border-line')}>
          <input type="radio" name={'label-rate-' + o.id} checked={r.rateId === rateId} disabled={!r.affordable || !!state.busy} onChange={() => setRateId(r.rateId)} />
          <span className="flex-1 text-ink">{r.carrier} {r.service}<small className="block text-[12px] text-muted">{r.estimatedDays != null ? `About ${r.estimatedDays} ${r.estimatedDays === 1 ? 'day' : 'days'} · ` : ''}{r.affordable ? `payout after label ${formatCents(r.payoutAfterLabelCents)}` : 'more than your payout for this order'}</small></span>
          <b className="tabular-nums text-ink">{formatCents(r.amountCents)}</b></label>)}</div></fieldset>
      : <p className="m-0 text-sm text-muted">No carrier offered a rate for this package and address. Check the package size or try again later.</p>)}
    {chosen && <p className="m-0 rounded-lg bg-canvas px-3 py-2 text-[13px] text-ink" data-testid="label-summary">Buyer paid {formatCents(quote.buyerPaidShippingCents)} shipping · Label {formatCents(chosen.amountCents)} · Your payout after label <b>{formatCents(chosen.payoutAfterLabelCents)}</b></p>}
    {state.error && <FormAlert error={state.error} />}
    <div className="flex flex-col gap-2 sm:flex-row">
      <button type="button" className="vbx-btn" disabled={!chosen || !!state.busy}
        onClick={() => run('buy', async () => {
          const shipment = await api.seller.buyLabel(o.id, { rateId, parcelPresetId: preset })
          onChange({ ...o, shipment, labelCostCents: (o.labelCostCents || 0) + shipment.labelCostCents, carrier: shipment.carrier, tracking: shipment.trackingNumber },
            `Label bought for ${o.id}. Print it, then mark the order as shipped.`)
        })}>{state.busy === 'buy' ? 'Buying…' : chosen ? `Buy label · ${formatCents(chosen.amountCents)}` : 'Buy label'}</button>
      <button type="button" className="vbx-btn-outline min-h-12" disabled={!!state.busy} onClick={() => { setOpen(false); setQuote(null); setState({ busy: '', error: null }) }}>Not now</button>
    </div>
  </section>
}
