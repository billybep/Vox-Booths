'use client'
// My Shop Dashboard › Shipping & pickup › Live carrier rates and labels (Shippo). Contract: docs/API_CONTRACT.md
// "Shipping with Shippo". The ship-from and return addresses are private: they are printed on labels and never shown
// to buyers in the storefront. Sizes go to the API as integers (tenths of an inch, ounces); the API validates them.
import { useState, type FormEvent } from 'react'
import { Home, Info, Package, Trash2 } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { CheckRow, Field, Panel, inputClass } from './ui'

type Address = { name: string; line1: string; line2: string; city: string; state: string; zip: string; phone: string; isHomeAddress: boolean; homeAddressAcknowledged: boolean; validated: boolean }
type Preset = { id: string; name: string; lengthTenthsIn: number; widthTenthsIn: number; heightTenthsIn: number; weightOz: number }
type Setup = { available: boolean; liveRates: boolean; defaultParcelPresetId: string | null; shipFrom: Address | null; returnAddress: Address | null; parcelPresets: Preset[]; maxParcelPresets: number; missing: string[] }

/** "10.5" → 105. Up to 3 digits and one decimal; anything else returns NaN so the API reports the field. */
export const inchesToTenths = (v: string) => { const m = /^(\d{1,3})(?:\.(\d))?$/.exec(v.trim()); return m ? Number(m[1]) * 10 + Number(m[2] ?? 0) : NaN }
export const tenthsToInches = (t: number) => `${Math.floor(t / 10)}${t % 10 ? '.' + (t % 10) : ''}`
const sizeLabel = (p: Preset) => `${tenthsToInches(p.lengthTenthsIn)} × ${tenthsToInches(p.widthTenthsIn)} × ${tenthsToInches(p.heightTenthsIn)} in · ${p.weightOz >= 16 ? `${Math.floor(p.weightOz / 16)} lb ${p.weightOz % 16 ? (p.weightOz % 16) + ' oz' : ''}`.trim() : p.weightOz + ' oz'}`

export function ShippingLabels() {
  const res = useResource<Setup>(() => api.seller.shippingSetup(), [])
  return <section aria-labelledby="live-rates-title" className="flex flex-col gap-5 pb-24 lg:pb-0">
    <h2 id="live-rates-title" className="m-0 font-display text-xl text-ink">Live carrier rates and labels</h2>
    <Async resource={res} skeleton="list">{(s) => s.available
      ? <SetupPanels setup={s} reload={res.reload} />
      : <Panel>
          <p className="m-0 flex items-start gap-2.5 text-sm leading-relaxed text-muted"><Info size={17} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" />
            <span>Real-time USPS, UPS and FedEx rates and printable labels aren’t switched on for the marketplace yet. Until then buyers pay your flat rate and you add tracking numbers from Orders.</span></p>
        </Panel>}</Async>
  </section>
}

function SetupPanels({ setup, reload }: { setup: Setup; reload: () => void }) {
  return <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
    <LiveRatesPanel setup={setup} reload={reload} />
    <PresetsPanel setup={setup} reload={reload} />
    <AddressPanel kind="ship-from" title="Ship-from address" initial={setup.shipFrom} reload={reload}
      intro="Where carriers pick up or where you drop off. Used to price rates and on labels; buyers don’t see it in the shop." />
    <AddressPanel kind="return" title="Return address" initial={setup.returnAddress} reload={reload}
      intro="Printed on every label, so the buyer sees it on the parcel. A PO box or studio address keeps your home private." />
  </div>
}

function LiveRatesPanel({ setup, reload }: { setup: Setup; reload: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const toggle = async (on: boolean, defaultParcelPresetId = setup.defaultParcelPresetId) => {
    setBusy(true); setError(null)
    try { await api.seller.setLiveRates({ liveRates: on, defaultParcelPresetId }); reload() } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const todo = [setup.missing.includes('shipFrom') && 'add your ship-from address', setup.missing.includes('parcelPreset') && 'save a package size', !setup.missing.includes('parcelPreset') && setup.missing.includes('defaultParcelPreset') && 'choose a default package size'].filter(Boolean)
  return <Panel title="Live rates at checkout">
    <p className="m-0 mb-3 text-sm leading-relaxed text-muted">Buyers choose a USPS, UPS or FedEx service priced for their address. If rates can’t be fetched, checkout uses your flat rate.</p>
    {error && <div className="mb-3"><FormAlert error={error} /></div>}
    <CheckRow checked={setup.liveRates} onChange={(v) => { if (!busy) toggle(v) }} label="Offer live carrier rates" hint={todo.length ? `First ${todo.join(', ')}.` : 'Rates use your default package size.'} />
    {setup.parcelPresets.length > 0 && <Field label="Default package size" className="mt-4">{(a) =>
      <select id={a.id} className={inputClass} value={setup.defaultParcelPresetId ?? ''} disabled={busy} onChange={(e) => toggle(setup.liveRates, e.target.value || null)}>
        <option value="">Choose a package size</option>
        {setup.parcelPresets.map((p) => <option key={p.id} value={p.id}>{p.name} ({sizeLabel(p)})</option>)}
      </select>}</Field>}
  </Panel>
}

const blankPreset = { name: '', length: '', width: '', height: '', lb: '0', oz: '' }
function PresetsPanel({ setup, reload }: { setup: Setup; reload: () => void }) {
  const [f, setF] = useState(blankPreset), [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const errs = fieldErrors(error)
  const set = (k: keyof typeof blankPreset, v: string) => setF((x) => ({ ...x, [k]: v }))
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null)
    const body = { name: f.name, lengthTenthsIn: inchesToTenths(f.length), widthTenthsIn: inchesToTenths(f.width), heightTenthsIn: inchesToTenths(f.height), weightOz: Number(f.lb || 0) * 16 + Number(f.oz || 0) }
    try { editing ? await api.seller.updateParcelPreset(editing, body) : await api.seller.createParcelPreset(body); setF(blankPreset); setEditing(null); reload() } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const remove = async (id: string) => { setError(null); try { await api.seller.deleteParcelPreset(id); reload() } catch (err) { setError(err) } }
  const edit = (p: Preset) => { setEditing(p.id); setF({ name: p.name, length: tenthsToInches(p.lengthTenthsIn), width: tenthsToInches(p.widthTenthsIn), height: tenthsToInches(p.heightTenthsIn), lb: String(Math.floor(p.weightOz / 16)), oz: String(p.weightOz % 16) }) }
  const full = setup.parcelPresets.length >= setup.maxParcelPresets && !editing
  return <Panel title="Package sizes">
    {setup.parcelPresets.length > 0 && <ul className="m-0 mb-4 flex list-none flex-col divide-y divide-line p-0">
      {setup.parcelPresets.map((p) => <li key={p.id} className="flex items-center gap-3 py-2.5">
        <Package size={18} aria-hidden="true" className="shrink-0 text-vb-blue-text" />
        <span className="min-w-0 flex-1"><b className="block truncate text-sm text-ink">{p.name}{p.id === setup.defaultParcelPresetId && <span className="ml-2 text-xs font-semibold text-muted">Default</span>}</b><small className="text-xs text-muted">{sizeLabel(p)}</small></span>
        <button type="button" className="btn-reset text-sm font-semibold text-vb-link underline" onClick={() => edit(p)}>Edit</button>
        <button type="button" className="btn-reset p-1 text-muted" aria-label={`Remove ${p.name}`} onClick={() => remove(p.id)}><Trash2 size={16} aria-hidden="true" /></button>
      </li>)}
    </ul>}
    {error && <div className="mb-3"><FormAlert error={Object.keys(errs).length ? { message: 'Please fix the highlighted fields.' } : error} /></div>}
    {full ? <p className="m-0 text-sm text-muted">You’ve saved {setup.maxParcelPresets} package sizes, the most allowed.</p> :
    <form onSubmit={submit} noValidate className="grid gap-3" aria-label={editing ? 'Edit package size' : 'Add a package size'}>
      <Field label="Name" error={errs.name}>{(a) => <input id={a.id} className={inputClass} value={f.name} placeholder="Mug box" onChange={(e) => set('name', e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
      <div className="grid grid-cols-3 gap-2">
        {(['length', 'width', 'height'] as const).map((k) => <Field key={k} label={`${k[0]!.toUpperCase()}${k.slice(1)} (in)`} error={errs[`${k}TenthsIn`]}>{(a) =>
          <input id={a.id} className={inputClass} inputMode="decimal" value={f[k]} onChange={(e) => set(k, e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>)}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:max-w-xs">
        <Field label="Weight (lb)" error={errs.weightOz}>{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.lb} onChange={(e) => set('lb', e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
        <Field label="Weight (oz)">{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.oz} onChange={(e) => set('oz', e.target.value)} aria-invalid={!!errs.weightOz || undefined} />}</Field>
      </div>
      <small className="text-xs text-muted">Packed size and weight, including the box. Inches to one decimal place.</small>
      <div className="flex flex-wrap gap-2">
        <button className="vbx-btn" type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save package size' : 'Add package size'}</button>
        {editing && <button className="vbx-btn-outline" type="button" onClick={() => { setEditing(null); setF(blankPreset); setError(null) }}>Cancel</button>}
      </div>
    </form>}
  </Panel>
}

function AddressPanel({ kind, title, intro, initial, reload }: { kind: 'ship-from' | 'return'; title: string; intro: string; initial: Address | null; reload: () => void }) {
  const empty = { name: '', line1: '', line2: '', city: '', state: '', zip: '', phone: '', isHomeAddress: false, homeAddressAcknowledged: false }
  const [f, setF] = useState(initial ? { ...empty, ...initial } : empty)
  const [busy, setBusy] = useState(false), [error, setError] = useState<any>(null), [saved, setSaved] = useState(false)
  const errs = fieldErrors(error)
  const set = (k: keyof typeof empty, v: any) => { setF((x) => ({ ...x, [k]: v })); setSaved(false) }
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null)
    try { await api.seller.saveShippingAddress(kind, f); setSaved(true); reload() } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const text = (k: 'name' | 'line1' | 'line2' | 'city' | 'phone', label: string, extra: Record<string, string> = {}) =>
    <Field label={label} error={errs[k]}>{(a) => <input id={a.id} className={inputClass} value={f[k]} onChange={(e) => set(k, e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} {...extra} />}</Field>
  return <Panel title={title}>
    <p className="m-0 mb-3 text-sm leading-relaxed text-muted">{intro}</p>
    {saved && <div role="status" className="mb-3 rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success">{title} saved{initial && !initial.validated ? ' (it will be checked again before a label is bought)' : ''}.</div>}
    {error && <div className="mb-3"><FormAlert error={Object.keys(errs).length ? { message: 'Please fix the highlighted fields.' } : error} /></div>}
    <form onSubmit={submit} noValidate className="grid gap-3" aria-label={title}>
      {text('name', 'Name on the label', { autoComplete: 'organization' })}
      {text('line1', 'Street address', { autoComplete: 'address-line1' })}
      {text('line2', 'Apartment, suite or PO box (optional)', { autoComplete: 'address-line2' })}
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.3fr)] gap-2">
        {text('city', 'City', { autoComplete: 'address-level2' })}
        <Field label="State" error={errs.state}>{(a) => <input id={a.id} className={inputClass} maxLength={2} value={f.state} onChange={(e) => set('state', e.target.value.toUpperCase())} autoComplete="address-level1" aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
        <Field label="ZIP" error={errs.zip}>{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.zip} onChange={(e) => set('zip', e.target.value)} autoComplete="postal-code" aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
      </div>
      {text('phone', 'Phone (optional, some carriers require it)', { autoComplete: 'tel', inputMode: 'tel' })}
      <CheckRow checked={f.isHomeAddress} onChange={(v) => set('isHomeAddress', v)} label="This is my home address" />
      {kind === 'return' && f.isHomeAddress && <div className="rounded-xl border border-line bg-canvas p-3">
        <p className="m-0 mb-2 flex items-start gap-2 text-sm text-ink"><Home size={16} aria-hidden="true" className="mt-0.5 shrink-0" />Buyers will see this address on every parcel you send. Consider a PO box or a studio address instead.</p>
        <CheckRow checked={f.homeAddressAcknowledged} onChange={(v) => set('homeAddressAcknowledged', v)} label="I understand and want to use my home address" />
        {errs.homeAddressAcknowledged && <p className="m-0 mt-1 text-xs font-semibold text-danger">{errs.homeAddressAcknowledged}</p>}
      </div>}
      <div><button className="vbx-btn" type="submit" disabled={busy}>{busy ? 'Saving…' : `Save ${title.toLowerCase()}`}</button></div>
    </form>
  </Panel>
}
