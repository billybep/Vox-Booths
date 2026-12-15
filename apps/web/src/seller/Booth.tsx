'use client'
// My Shop Dashboard › Your Booth. PUT /api/seller/shop body is unchanged: the shop fields plus
// policies with the edited return policy ({ ...shop, policies: { ...shop.policies, returns } }).
import { useRef, useState, type FormEvent } from 'react'
import { ExternalLink, ImagePlus, Lock, MessageCircle, Store, Upload } from 'lucide-react'
import { US_STATES, cityLooksLikeState, CITY_NOT_STATE_MESSAGE } from '@voxbazaar/shared'
import { boothAddress, useSiteOrigin } from '../lib/origin'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { Media } from '../components/Cards'
import { readableAccent } from '../views/Shop'
import { slugify } from '../lib/format'
import { href } from '../lib/router'
import { Field, PageHeader, Panel, StatusPill, inputClass } from './ui'

const STATES = US_STATES as Record<string, string>
const VISIBILITY: Record<string, { label: string; body: string }> = {
  approved: { label: 'Live', body: 'Buyers can find your booth and published products.' },
  pending: { label: 'Under review', body: 'Set everything up now. Buyers will see your booth once VoxBooths approves it.' },
  rejected: { label: 'Not approved', body: 'Your booth isn’t visible to buyers.' },
  suspended: { label: 'Suspended', body: 'Your booth is hidden from buyers.' },
}

export function SellerBooth() {
  const res = useResource<any>(() => api.seller.shop(), [])
  return <Async resource={res} skeleton="list">{(shop) => <BoothForm shop={shop} />}</Async>
}

function BoothForm({ shop }: { shop: any }) {
  const [f, setF] = useState<any>({ ...shop, returns: shop.policies?.returns || '' })
  const [state, setState] = useState<{ busy: boolean; error: any; saved: boolean }>({ busy: false, error: null, saved: false })
  const [uploading, setUploading] = useState<'' | 'logo' | 'cover'>('')
  const formRef = useRef<HTMLFormElement>(null)
  // Checks the form can make on its own, so the seller is told before a request goes out. The API applies the
  // same rules server-side; these only save a round trip.
  const [localErrs, setLocalErrs] = useState<Record<string, string>>({})
  const set = (k: string, v: unknown) => {
    setF((x: any) => ({ ...x, [k]: v }))
    setLocalErrs(({ [k]: _cleared, ...rest }) => rest)
    setState((s) => (s.saved ? { ...s, saved: false } : s))
  }
  const errs: Record<string, string> = { ...fieldErrors(state.error), ...localErrs }
  const upload = async (file: File, k: 'logo' | 'cover') => {
    setUploading(k); setState((s) => ({ ...s, error: null }))
    try { const { url } = await api.media.upload(file, { maxEdge: k === 'cover' ? 2400 : 800 }); set(k, url) } catch (e) { setState((s) => ({ ...s, error: e })) } finally { setUploading('') }
  }
  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    const bad: Record<string, string> = {}
    if (cityLooksLikeState(f.city)) bad.city = CITY_NOT_STATE_MESSAGE
    setLocalErrs(bad)
    if (Object.keys(bad).length) {
      setState({ busy: false, error: { message: 'Please fix the highlighted fields.' }, saved: false })
      setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid=\"true\"]')?.focus(), 30)
      return
    }
    setState({ busy: true, error: null, saved: false })
    try { const s = await api.seller.updateShop({ ...f, policies: { ...shop.policies, returns: f.returns } }); setF({ ...s, returns: s.policies?.returns || '' }); setState({ busy: false, error: null, saved: true }) }
    catch (error) {
      setState({ busy: false, error, saved: false })
      setTimeout(() => (formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') || document.getElementById('booth-alert'))?.focus(), 30)
    }
  }
  const status = VISIBILITY[f.status] || { label: f.status, body: '' }
  const live = f.status === 'approved'
  const color = /^#[0-9a-f]{6}$/i.test(f.brandColor || '') ? f.brandColor : '#1B63E0'
  const accent = readableAccent(color)
  const slugPreview = slugify(f.slug) || 'your-shop'
  const origin = useSiteOrigin()
  const text = (k: string, label: string, opts: { max?: number; hint?: string; placeholder?: string; type?: string } = {}) =>
    <Field label={label} error={errs[k]} hint={opts.hint ?? (opts.max ? `${(f[k] || '').length}/${opts.max}` : undefined)}>{(a) =>
      <input id={a.id} className={inputClass} type={opts.type || 'text'} maxLength={opts.max} value={f[k] || ''} onChange={(e) => set(k, e.target.value)} placeholder={opts.placeholder} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
  const imagePicker = (k: 'logo' | 'cover', label: string, shape: string) => <div className="flex flex-col gap-1.5">
    <span className="text-sm font-semibold text-ink">{label}</span>
    <div className="flex items-center gap-3">
      <div className={'shrink-0 overflow-hidden border border-line bg-photo ' + shape}><Media src={f[k]} alt={`Current ${label.toLowerCase()}`} eager className="size-full" fallback={<span className="grid size-full place-items-center text-muted"><ImagePlus size={20} aria-hidden="true" /></span>} /></div>
      <label className="vbx-btn-outline cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue"><Upload size={15} aria-hidden="true" /> {uploading === k ? 'Uploading…' : f[k] ? 'Replace' : 'Upload'}
        <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={!!uploading} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file, k) }} /></label>
    </div>
  </div>

  return <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-5 pb-24 lg:pb-0">
    <PageHeader title="Your Booth" description="Your branded storefront: name, look, story and policies. This is what buyers see at your booth address."
      actions={<>
        {live && <a className="vbx-btn-outline min-h-12" href={href('/shop/' + shop.slug)}><ExternalLink size={16} aria-hidden="true" /> View booth</a>}
        <button className="vbx-btn hidden lg:inline-flex" type="submit" disabled={state.busy || !!uploading}>{state.busy ? 'Saving…' : 'Save booth'}</button>
      </>} />
    {state.saved && <div role="status" className="rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success">Booth saved.{live && <> <a className="underline" href={href('/shop/' + f.slug)}>View your booth</a></>}</div>}
    {state.error && <div id="booth-alert" tabIndex={-1}><FormAlert error={Object.keys(errs).length ? { message: 'Please fix the highlighted fields.' } : state.error} /></div>}

    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
      <div className="flex min-w-0 flex-col gap-5">
        <Panel title="Visibility" action={<StatusPill status={f.status} label={status.label} />}>
          <p className="m-0 text-sm leading-relaxed text-muted">{status.body}{f.statusReason && !live ? ` Reason: ${f.statusReason}` : ''}</p>
        </Panel>

        <Panel title="Identity">
          <div className="grid gap-4">
            {text('name', 'Shop name', { max: 80 })}
            <Field label="Booth address" error={errs.slug} hint={<>Your booth: <b className="break-all text-ink">{boothAddress(origin, slugPreview)}</b>. 3–50 letters, numbers or dashes. Changing it breaks links you’ve already shared.</>}>{(a) =>
              <div className={'flex h-12 items-center rounded-xl border bg-surface focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue ' + (a.invalid ? 'border-danger' : 'border-outline')}>
                <span aria-hidden="true" className="hidden pl-3.5 text-[15px] text-muted sm:inline">{origin}/shop/</span>
                <input id={a.id} value={f.slug || ''} onChange={(e) => set('slug', e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} autoCapitalize="none" spellCheck={false}
                  className="h-full min-w-0 flex-1 rounded-xl border-0 bg-transparent px-3.5 text-[16px] text-ink outline-none sm:pl-0.5 md:text-[15px]" />
              </div>}</Field>
            {text('tagline', 'Tagline', { max: 110, placeholder: 'Wheel-thrown stoneware for everyday rituals.', hint: `${(f.tagline || '').length}/110 · Needed to launch your booth. One line buyers see under your shop name.` })}
            {text('category', 'What you make', { max: 60, placeholder: 'Ceramics' })}
          </div>
        </Panel>

        <Panel title="Branding">
          <div className="grid gap-5 sm:grid-cols-2">
            {imagePicker('logo', 'Logo', 'size-16 rounded-xl')}
            {imagePicker('cover', 'Cover photo', 'h-16 w-28 rounded-lg')}
          </div>
          <small className="mt-2 block text-xs text-muted">JPG, PNG or WebP. Use a wide cover photo (about 3:1) of your studio or work.</small>
          <div className="mt-5">
            <Field label="Brand color" error={errs.brandColor} hint={accent.toLowerCase() !== color.toLowerCase() ? <>Buttons use a slightly darker shade (<span className="font-mono">{accent}</span>) so white text stays readable.</> : 'Used for buttons, highlights and the edge of your cover photo.'}>{(a) =>
              <div className="flex items-center gap-2">
                <input type="color" value={color} onChange={(e) => set('brandColor', e.target.value)} aria-label="Pick brand color" className="h-12 w-14 shrink-0 cursor-pointer rounded-xl border border-outline bg-surface p-1" />
                <input id={a.id} className={inputClass + ' max-w-40 font-mono'} value={f.brandColor || ''} onChange={(e) => set('brandColor', e.target.value)} placeholder="#1B63E0" maxLength={7} spellCheck={false} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />
              </div>}</Field>
          </div>
        </Panel>

        <Panel title="About the Maker">
          <Field label="Your story" hint={`${(f.story || '').length}/1400 · Needed to launch your booth. Your craft, materials and what inspires you.`}>{(a) =>
            <textarea id={a.id} rows={7} maxLength={1400} value={f.story || ''} onChange={(e) => set('story', e.target.value)} aria-describedby={a.describedBy} className={inputClass.replace('h-12', 'min-h-36') + ' resize-y py-3'} />}</Field>
        </Panel>

        <Panel title="Location">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            {text('city', 'City')}
            <Field label="State" error={errs.state}>{(a) => <select id={a.id} className={inputClass} value={f.state || ''} onChange={(e) => set('state', e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined}>{Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>}</Field>
          </div>
          <p className="m-0 mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted"><Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0" /> Only your city and state are shown publicly. Never enter a home street address here.</p>
        </Panel>

        <Panel title="Links">
          <div className="grid gap-4 sm:grid-cols-2">
            {text('instagram', 'Instagram', { type: 'url', placeholder: 'https://instagram.com/yourshop', hint: 'Optional' })}
            {text('website', 'Website', { type: 'url', placeholder: 'https://yourshop.com', hint: 'Optional' })}
          </div>
        </Panel>

        <Panel title="Policies">
          <Field label="Return policy" hint="Shown on your booth and every product. The VoxBooths Buyer Promise always applies.">{(a) =>
            <textarea id={a.id} rows={3} value={f.returns} onChange={(e) => set('returns', e.target.value)} aria-describedby={a.describedBy} className={inputClass.replace('h-12', 'min-h-24') + ' resize-y py-3'} />}</Field>
          <p className="m-0 mt-3 text-xs leading-relaxed text-muted">Shipping rates, processing time and local pickup are set in <a className="font-semibold text-vb-link underline" href={href('/studio/shipping')}>Shipping</a>.</p>
        </Panel>
      </div>

      {/* Live preview of the booth header buyers see */}
      <aside aria-label="Booth preview" className="min-w-0 lg:sticky lg:top-24">
        <Panel title="Preview">
          <div className="overflow-hidden rounded-xl border border-line" aria-hidden="true">
            <div className="relative aspect-[3/1] bg-photo"><Media src={f.cover} alt="" className="size-full" /><div className="absolute inset-x-0 bottom-0 h-1" style={{ background: accent }} /></div>
            <div className="px-4 pb-4">
              <div className="relative -mt-7 size-14 overflow-hidden rounded-xl border-[3px] border-surface bg-surface shadow"><Media src={f.logo} alt="" className="size-full" fallback={<span aria-hidden="true" className="grid size-full place-items-center font-display text-xl font-semibold text-white" style={{ background: accent }}>{(f.name || 'V')[0]}</span>} /></div>
              <p className="m-0 mt-2 flex items-center gap-1 text-[10px] font-bold uppercase tracking-[.13em]" style={{ color: accent }}><Store size={11} /> {shop.founding ? 'Founding Maker' : 'Independent maker'}</p>
              <p className="m-0 font-display text-[22px] font-semibold leading-tight text-ink">{f.name || 'Your shop name'}</p>
              <p className="m-0 mt-1 text-[13px] text-ink-soft">{f.tagline || 'Your tagline'}</p>
              <p className="m-0 mt-1 text-xs text-muted">{f.city || 'City'}, {f.state}</p>
              <span className="mt-3 inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3.5 text-[13px] font-semibold text-white" style={{ background: accent }}><MessageCircle size={14} /> Message the maker</span>
            </div>
          </div>
          <button className="vbx-btn mt-4 hidden w-full lg:inline-flex" type="submit" disabled={state.busy || !!uploading}>{state.busy ? 'Saving…' : 'Save booth'}</button>
        </Panel>
      </aside>
    </div>

    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface px-4 py-3 pb-[calc(12px+env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(16,36,72,.08)] lg:hidden">
      <div className="mx-auto flex max-w-[720px] items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-sm text-muted" aria-hidden="true">{state.saved ? 'Saved' : uploading ? 'Uploading…' : status.label}</span>
        <button className="vbx-btn shrink-0" type="submit" disabled={state.busy || !!uploading}>{state.busy ? 'Saving…' : 'Save booth'}</button>
      </div>
    </div>
  </form>
}
