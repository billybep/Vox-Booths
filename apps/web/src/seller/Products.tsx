'use client'
// My Shop Dashboard › Products and the product editor. Request bodies are unchanged from the
// previous version (see docs/API_CONTRACT.md); prices are typed in dollars and sent as integer cents.
import { MIN_LISTING_PHOTOS, categoryLabel } from '@voxbazaar/shared'
import { useMemo, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ExternalLink, ImagePlus, Pencil, Plus, Search, Star, Trash2, Upload } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert, statusLabel } from '../components/ui'
import { ConfirmModal } from '../dashboard/DashboardShell'
import { Media } from '../components/Cards'
import { centsToDollars, dollarsToCents, formatCents } from '../lib/format'
import { href, navigate, useRoute } from '../lib/router'
import { CheckRow, Field, MoneyInput, PageHeader, Panel, StatusPill, inputClass, inventoryOf } from './ui'

const VIEWS: [string, string, (p: any) => boolean][] = [
  ['all', 'All', () => true],
  ['published', 'Published', (p) => p.status === 'published'],
  ['draft', 'Drafts', (p) => p.status === 'draft'],
  ['attention', 'Low or sold out', (p) => ['low_stock', 'sold_out'].includes(inventoryOf(p).key)],
  ['removed', 'Removed by VoxBooths', (p) => p.status === 'removed'],
]

// ---------------- Products list ----------------
export function SellerProducts() {
  const res = useResource<any[]>(() => api.seller.products(), [])
  const cats = useResource<any[]>(() => api.catalog.categories(), [])
  const [q, setQ] = useState('')
  const [view, setView] = useState('all')
  const [confirm, setConfirm] = useState<any>(null)
  const [deleteError, setDeleteError] = useState<any>(null)
  const catName = (slug: string) => categoryLabel(slug, cats.data)
  const remove = async () => {
    setDeleteError(null)
    try { await api.seller.deleteProduct(confirm.id); setConfirm(null); res.reload() } catch (e) { setDeleteError(e) }
  }
  return <div className="flex flex-col gap-5">
    <PageHeader title="Products" description="Listings, stock, variations and personalization. Buyers see published products in your booth and in Shop All."
      actions={<a className="vbx-btn" href={href('/studio/products/new')}><Plus size={17} aria-hidden="true" /> Add product</a>} />
    <Async resource={res} skeleton="list">{(list) => {
      const counts = Object.fromEntries(VIEWS.map(([k, , t]) => [k, list.filter(t).length]))
      const views = VIEWS.filter(([k]) => k !== 'removed' || counts.removed > 0)
      const shown = list.filter(VIEWS.find(([k]) => k === view)![2]).filter((p) => !q || p.title.toLowerCase().includes(q.toLowerCase()))
      if (!list.length) return <Panel><div className="py-8 text-center">
        <ImagePlus size={28} aria-hidden="true" className="mx-auto text-vb-blue-text" />
        <p className="m-0 mt-2 font-semibold text-ink">No products yet</p>
        <p className="m-0 mt-1 text-sm text-muted">Add your first product with photos, a price and shipping details.</p>
        <a className="vbx-btn mt-4" href={href('/studio/products/new')}><Plus size={17} aria-hidden="true" /> Add product</a>
      </div></Panel>
      return <Panel>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div role="group" aria-label="Filter products" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
            {views.map(([k, label]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} className="vbx-chip shrink-0">
              {label}<span className="text-xs font-medium opacity-75">{counts[k]}</span></button>)}
          </div>
          <label className="flex h-11 items-center gap-2 rounded-xl border border-outline bg-surface px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue md:w-64">
            <Search size={17} aria-hidden="true" className="shrink-0 text-muted" /><span className="sr-only">Search your products</span>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your products" className="h-full min-w-0 flex-1 border-0 bg-transparent text-[15px] outline-none" />
          </label>
        </div>
        <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{shown.length} of {list.length} {list.length === 1 ? 'product' : 'products'}</p>
        {shown.length === 0 ? <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">No products match this view.</p> : <>
          {/* Tablet and desktop */}
          <div className="mt-2 hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">Your products</caption>
              <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
                <th scope="col" className="py-2 pr-3 font-semibold">Product</th><th scope="col" className="py-2 pr-3 font-semibold">Price</th>
                <th scope="col" className="py-2 pr-3 font-semibold">Inventory</th><th scope="col" className="py-2 pr-3 font-semibold">Status</th><th scope="col" className="py-2"><span className="sr-only">Actions</span></th>
              </tr></thead>
              <tbody>{shown.map((p, i) => { const inv = inventoryOf(p); return <tr key={p.id} className="border-b border-line last:border-0">
                <td className="py-3 pr-3"><div className="flex items-center gap-3">
                  <Media className="size-14 shrink-0 overflow-hidden rounded-lg bg-photo" src={p.images[0]} alt="" eager={i < 3} />
                  <span className="min-w-0"><a href={href('/studio/products/' + p.id)} className="inline-flex min-h-6 items-center font-semibold text-ink no-underline hover:text-vb-link hover:underline">{p.title}</a>
                    <small className="block text-xs text-muted">{[catName(p.category), p.variants && `${p.variants.options.length} ${p.variants.name.toLowerCase()} options`, p.personalization && 'Personalizable'].filter(Boolean).join(' · ')}</small>
                    {p.status === 'removed' && p.moderationReason && <small className="block text-xs text-danger">Removed: {p.moderationReason}</small>}</span>
                </div></td>
                <td className="whitespace-nowrap py-3 pr-3 tabular-nums">{formatCents(p.salePriceCents ?? p.priceCents)}{p.salePriceCents != null && <s className="ml-1.5 text-xs text-muted">{formatCents(p.priceCents)}</s>}</td>
                <td className="py-3 pr-3"><StatusPill status={inv.key} label={inv.label} /></td>
                <td className="py-3 pr-3"><StatusPill status={p.status} label={statusLabel(p.status)} /></td>
                <td className="py-3"><div className="flex justify-end gap-1">
                  <a className="vbx-btn-outline min-h-10 px-3" href={href('/studio/products/' + p.id)}><Pencil size={15} aria-hidden="true" /> Edit</a>
                  {p.status === 'published' && <a className="vbx-btn-outline size-10 min-h-10 px-0" href={href('/product/' + p.slug)} aria-label={`View ${p.title} in your booth`}><ExternalLink size={15} /></a>}
                  <button type="button" className="vbx-btn-outline size-10 min-h-10 px-0 hover:border-danger hover:text-danger" aria-label={`Delete ${p.title}`} onClick={() => { setDeleteError(null); setConfirm(p) }}><Trash2 size={15} /></button>
                </div></td>
              </tr> })}</tbody>
            </table>
          </div>
          {/* Phones */}
          <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0 md:hidden">
            {shown.map((p, i) => { const inv = inventoryOf(p); return <li key={p.id} className="rounded-xl border border-line p-3">
              <div className="flex gap-3">
                <Media className="size-16 shrink-0 overflow-hidden rounded-lg bg-photo" src={p.images[0]} alt="" eager={i < 3} />
                <div className="min-w-0 flex-1">
                  <a href={href('/studio/products/' + p.id)} className="inline-flex min-h-6 items-center font-semibold text-ink no-underline">{p.title}</a>
                  <p className="m-0 mt-0.5 text-sm tabular-nums text-ink">{formatCents(p.salePriceCents ?? p.priceCents)}{p.salePriceCents != null && <s className="ml-1.5 text-xs text-muted">{formatCents(p.priceCents)}</s>}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5"><StatusPill status={inv.key} label={inv.label} /><StatusPill status={p.status} label={statusLabel(p.status)} /></div>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-[1fr_auto_auto] gap-2">
                <a className="vbx-btn-outline" href={href('/studio/products/' + p.id)}><Pencil size={15} aria-hidden="true" /> Edit</a>
                {p.status === 'published' ? <a className="vbx-btn-outline size-11 px-0" href={href('/product/' + p.slug)} aria-label={`View ${p.title} in your booth`}><ExternalLink size={16} /></a> : <span />}
                <button type="button" className="vbx-btn-outline size-11 px-0" aria-label={`Delete ${p.title}`} onClick={() => { setDeleteError(null); setConfirm(p) }}><Trash2 size={16} /></button>
              </div>
            </li> })}
          </ul>
        </>}
      </Panel>
    }}</Async>
    {confirm && <ConfirmModal title={`Delete “${confirm.title}”?`} detail="This removes the listing from your booth. Past orders are not affected." confirmLabel="Delete" danger onConfirm={remove} onClose={() => setConfirm(null)}>
      {deleteError && <FormAlert error={deleteError} />}
    </ConfirmModal>}
  </div>
}

// ---------------- Product editor ----------------
type Option = { label: string; price: string; stock: string }
type Form = {
  id?: string; title: string; category: string; description: string; materials: string; price: string; salePrice: string; madeToOrder: boolean; vintage: boolean; stock: string
  images: string[]; videoUrl: string; procMin: string | number; procMax: string | number; hasVariants: boolean; variantName: string; variantOptions: Option[]
  hasPers: boolean; persLabel: string; persMax: string; persRequired: boolean; weightOz: string | number; dimensions: string; status: string; slug?: string
  // The listing version this form was loaded from, sent back unchanged so the API can refuse a save over newer data (D7).
  updatedAt?: string
}
const emptyProduct: Form = { title: '', category: '', description: '', materials: '', price: '', salePrice: '', madeToOrder: false, vintage: false, stock: '1', images: [], videoUrl: '',
  procMin: '', procMax: '', hasVariants: false, variantName: 'Size', variantOptions: [{ label: '', price: '', stock: '' }], hasPers: false, persLabel: '', persMax: '20', persRequired: true,
  weightOz: '', dimensions: '', status: 'published' }

const toForm = (p: any): Form => ({ ...emptyProduct, id: p.id, slug: p.slug, title: p.title, category: p.category, description: p.description, materials: p.materials, price: centsToDollars(p.priceCents),
  salePrice: p.salePriceCents != null ? centsToDollars(p.salePriceCents) : '', madeToOrder: p.stock == null && !p.variants?.options?.some((o: any) => o.stock != null), vintage: p.tags.includes('vintage'), stock: p.stock == null ? '' : String(p.stock),
  images: p.images, videoUrl: p.videoUrl || '', procMin: p.processingDays?.[0] ?? '', procMax: p.processingDays?.[1] ?? '', hasVariants: !!p.variants, variantName: p.variants?.name || 'Size',
  variantOptions: p.variants?.options.map((o: any) => ({ label: o.label, price: o.priceCents ? centsToDollars(o.priceCents) : '', stock: o.stock != null ? String(o.stock) : '' })) || [{ label: '', price: '', stock: '' }],
  hasPers: !!p.personalization, persLabel: p.personalization?.label || '', persMax: String(p.personalization?.maxLength || 20), persRequired: p.personalization?.required ?? true,
  weightOz: p.weightOz ?? '', dimensions: p.dimensions || '', status: p.status, updatedAt: p.updatedAt })

// Edit saves that would risk overwriting newer stock: a stale version (from the API) or no version to check against.
const VERSION_CONFLICTS = ['PRODUCT_CHANGED', 'VERSION_MISSING']

export function SellerProductEditor({ id }: { id?: string }) {
  const res = useResource<any>(() => (id ? api.seller.product(id) : Promise.resolve(null)), [id])
  // Keyed by version too, so loading the latest listing after a conflict starts the form from fresh values.
  return <Async resource={res} skeleton="list">{(p) => <ProductForm key={(id || 'new') + ':' + (p?.updatedAt || '')} initial={p ? toForm(p) : emptyProduct} onReload={res.reload} />}</Async>
}

function ProductForm({ initial, onReload }: { initial: Form; onReload: () => void }) {
  const [f, setF] = useState<Form>(initial)
  const cats = useResource<any[]>(() => api.catalog.categories(), [])
  // A new product redirects to its edit page with ?saved=1 so the confirmation survives the remount.
  const { params } = useRoute()
  const [state, setState] = useState<{ busy: boolean; error: any; saved: boolean }>({ busy: false, error: null, saved: params.get('saved') === '1' })
  const [uploading, setUploading] = useState<'' | 'images' | 'video'>('')
  const formRef = useRef<HTMLFormElement>(null)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF((x) => ({ ...x, [k]: v })); setState((s) => (s.saved ? { ...s, saved: false } : s)) }
  const setOption = (i: number, patch: Partial<Option>) => set('variantOptions', f.variantOptions.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const errs = fieldErrors(state.error)
  const perOptionStock = !f.madeToOrder && f.hasVariants && f.variantOptions.some((o) => o.stock !== '')
  const inv = inventoryOf({ madeToOrder: f.madeToOrder, stock: f.stock === '' ? null : Number(f.stock), variants: f.hasVariants ? { options: f.variantOptions.filter((o) => o.label.trim()) } : null })

  const upload = async (file: File, field: 'images' | 'video') => {
    setUploading(field); setState((s) => ({ ...s, error: null }))
    try { const { url } = await api.media.upload(file, { maxEdge: 2000 }); field === 'images' ? set('images', [...f.images, url].slice(0, 8)) : set('videoUrl', url) } catch (e) { setState((s) => ({ ...s, error: e })) } finally { setUploading('') }
  }
  const fail = (error: any) => {
    setState({ busy: false, error, saved: false })
    setTimeout(() => (formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') || document.getElementById('editor-alert'))?.focus(), 30)
  }
  const reloadLatest = () => { navigate('/studio/products/' + f.id, { replace: true }); onReload() }
  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    // Never send an edit without the loaded version: the API would save it without checking for newer stock.
    if (f.id && !f.updatedAt) return fail({ code: 'VERSION_MISSING', message: 'This listing’s version is missing, so your changes can’t be checked against newer data.' })
    setState({ busy: true, error: null, saved: false })
    const body = {
      id: f.id, ...(f.id ? { updatedAt: f.updatedAt } : {}), title: f.title, category: f.category, description: f.description, materials: f.materials, priceCents: dollarsToCents(f.price),
      salePriceCents: f.salePrice === '' ? null : dollarsToCents(f.salePrice), madeToOrder: f.madeToOrder, vintage: f.vintage, stock: f.madeToOrder ? null : Number.parseInt(f.stock, 10),
      images: f.images, videoUrl: f.videoUrl, processingDays: f.procMin && f.procMax ? [Number(f.procMin), Number(f.procMax)] : null,
      variants: f.hasVariants ? { name: f.variantName.trim() || 'Option', options: f.variantOptions.filter((o) => o.label.trim()).map((o) => ({ label: o.label.trim(), ...(o.price !== '' ? { priceCents: dollarsToCents(o.price) } : {}), ...(o.stock !== '' && !f.madeToOrder ? { stock: Number.parseInt(o.stock, 10) } : {}) })) } : null,
      personalization: f.hasPers ? { label: f.persLabel.trim() || 'Personalization', maxLength: Math.max(1, Math.min(200, Number(f.persMax) || 20)), required: f.persRequired } : null,
      weightOz: f.weightOz === '' ? null : Number(f.weightOz), dimensions: f.dimensions, status: f.status,
    }
    try {
      const saved = await api.seller.saveProduct(body)
      setState({ busy: false, error: null, saved: true })
      // The saved listing carries its new version, which the next save sends back.
      if (!f.id) navigate('/studio/products/' + saved.id + '?saved=1', { replace: true }); else setF(toForm(saved))
    } catch (error) { fail(error) }
  }
  // Publishing needs MIN_LISTING_PHOTOS photos (the API decides; listings published before the rule keep theirs).
  const hadPublished = initial.status === 'published' ? initial.images.length : 0
  const needPhotos = f.status === 'published' && f.images.length < (hadPublished ? Math.min(MIN_LISTING_PHOTOS, hadPublished) : MIN_LISTING_PHOTOS)
  const saveLabel = state.busy ? 'Saving…' : f.id ? 'Save changes' : f.status === 'published' ? 'Publish product' : 'Save draft'
  const textarea = inputClass.replace('h-12', 'min-h-28') + ' resize-y py-3'

  return <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-5 pb-24 lg:pb-0">
    <a href={href('/studio/products')} className="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm font-semibold text-vb-link no-underline hover:underline"><ArrowLeft size={16} aria-hidden="true" /> Back to products</a>
    <PageHeader title={f.id ? 'Edit product' : 'Add a product'} meta={f.id ? <StatusPill status={f.status} label={statusLabel(f.status)} /> : undefined}
      description="Title, category and price are required. Everything else helps buyers decide."
      actions={<>
        {f.id && f.status === 'published' && f.slug && <a className="vbx-btn-outline min-h-12" href={href('/product/' + f.slug)}><ExternalLink size={16} aria-hidden="true" /> View in booth</a>}
        <button className="vbx-btn hidden lg:inline-flex" type="submit" disabled={state.busy || !!uploading}>{saveLabel}</button>
      </>} />
    {state.saved && <div role="status" className="rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success">Product saved.</div>}
    {state.error && VERSION_CONFLICTS.includes(state.error.code) ? <div id="editor-alert" tabIndex={-1} role="alert" className="rounded-xl border border-warn bg-warn-wash px-4 py-3 text-sm text-ink">
      <b className="block">{state.error.code === 'PRODUCT_CHANGED' ? 'This listing changed since you opened it' : 'This listing needs to be reloaded'}</b>
      <p className="m-0 mt-1 text-ink-soft">{state.error.code === 'PRODUCT_CHANGED' ? 'Something updated it in the meantime, for example an item sold, so saving now could overwrite the current stock.' : state.error.message} Your changes on this page haven’t been saved. Load the latest version, then make your changes again.</p>
      <button type="button" className="vbx-btn-outline mt-3 min-h-11" onClick={reloadLatest}>Load latest version</button>
    </div>
      : state.error && <div id="editor-alert" tabIndex={-1}><FormAlert error={Object.keys(errs).length ? { message: 'Please fix the highlighted fields.' } : state.error} /></div>}

    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
      <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
        <Panel title="Basics" className="order-1 lg:order-none">
          <div className="grid gap-4">
            <Field label="Title (required)" error={errs.title} hint="Say what it is, what it’s made of and who it’s for.">{(a) =>
              <input id={a.id} className={inputClass} maxLength={140} value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="Hand-thrown stoneware mug" aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
            <Field label="Category (required)" error={errs.category}>{(a) =>
              <select id={a.id} className={inputClass} value={f.category} onChange={(e) => set('category', e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined}>
                <option value="">Choose a category</option>{(cats.data || []).map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select>}</Field>
            <Field label="Description" hint={`${f.description.length}/4000 · What it is, how it’s made, how to care for it.`}>{(a) =>
              <textarea id={a.id} className={textarea} rows={6} maxLength={4000} value={f.description} onChange={(e) => set('description', e.target.value)} aria-describedby={a.describedBy} />}</Field>
            <Field label="Materials">{(a) => <input id={a.id} className={inputClass} value={f.materials} onChange={(e) => set('materials', e.target.value)} placeholder="Stoneware clay, food-safe glaze" />}</Field>
            <div className="grid gap-2 sm:grid-cols-2">
              <CheckRow checked={f.madeToOrder} onChange={(v) => set('madeToOrder', v)} label="Made to order" hint="No fixed stock; you make it after it’s ordered." />
              <CheckRow checked={f.vintage} onChange={(v) => set('vintage', v)} label="Vintage item" hint="Adds the Vintage label and filter in Shop All." />
            </div>
          </div>
        </Panel>

        <Panel title="Photos & video" className="order-2 lg:order-none" action={<span className={'text-sm ' + (needPhotos ? 'font-semibold text-warn' : 'text-muted')} data-photo-count>{needPhotos ? `${f.images.length} of ${MIN_LISTING_PHOTOS} needed to publish` : `${f.images.length} of 8 photos`}</span>}>
          <ul className="m-0 grid list-none grid-cols-3 gap-2 p-0 sm:grid-cols-4">
            {f.images.map((src, i) => <li key={src + i} className="relative aspect-square overflow-hidden rounded-xl border border-line bg-photo">
              <Media src={src} alt={`Photo ${i + 1}${i === 0 ? ', main photo' : ''}`} className="size-full" />
              {i === 0 && <span className="absolute left-1.5 top-1.5 rounded-full bg-surface/95 px-2 py-0.5 text-[11px] font-bold text-chip-deep">Main</span>}
              <div className="absolute inset-x-1.5 bottom-1.5 flex justify-end gap-1">
                {i > 0 && <button type="button" onClick={() => set('images', [src, ...f.images.filter((_, j) => j !== i)])} aria-label={`Make photo ${i + 1} the main photo`} className="btn-reset grid size-9 place-items-center rounded-full bg-surface/95 text-ink shadow-sm hover:text-vb-link"><Star size={15} /></button>}
                <button type="button" onClick={() => set('images', f.images.filter((_, j) => j !== i))} aria-label={`Remove photo ${i + 1}`} className="btn-reset grid size-9 place-items-center rounded-full bg-surface/95 text-ink shadow-sm hover:text-danger"><Trash2 size={15} /></button>
              </div>
            </li>)}
            {f.images.length < 8 && <li><label className="flex aspect-square cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-outline bg-canvas text-center text-sm font-semibold text-vb-link focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue hover:border-vb-blue">
              <ImagePlus size={22} aria-hidden="true" />{uploading === 'images' ? 'Uploading…' : 'Add photo'}
              <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={!!uploading} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file, 'images') }} />
            </label></li>}
          </ul>
          {errs.images && <p role="alert" className="m-0 mt-2 text-xs font-semibold text-danger">{errs.images}</p>}
          <p className="m-0 mt-2 text-xs leading-relaxed text-muted">Add at least {MIN_LISTING_PHOTOS} photos to publish, up to 8: the whole piece, a close-up of the detail, and one in use or to show its size. JPG, PNG or WebP. The first photo is the main image in Shop All and your booth.</p>
          <div className="mt-4 border-t border-line pt-4">
            {f.videoUrl ? <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
              <video src={f.videoUrl} controls muted className="max-h-56 w-full rounded-xl bg-black" />
              <button type="button" className="vbx-btn-outline" onClick={() => set('videoUrl', '')}><Trash2 size={15} aria-hidden="true" /> Remove video</button>
            </div> : <label className="vbx-btn-outline w-fit cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue"><Upload size={16} aria-hidden="true" /> {uploading === 'video' ? 'Uploading video…' : 'Add a short product video (MP4 or WebM)'}
              <input type="file" accept="video/mp4,video/webm" className="sr-only" disabled={!!uploading} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file, 'video') }} /></label>}
          </div>
        </Panel>

        <Panel title="Variations" className="order-4 lg:order-none">
          <CheckRow checked={f.hasVariants} onChange={(v) => set('hasVariants', v)} label="This product comes in different options" hint="One option type, such as size, color, style or material." />
          {f.hasVariants && <div className="mt-4 grid gap-3">
            <Field label="Option type" className="sm:max-w-xs">{(a) => <input id={a.id} className={inputClass} value={f.variantName} onChange={(e) => set('variantName', e.target.value)} placeholder="Size" />}</Field>
            <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_44px] gap-2 text-xs font-semibold uppercase tracking-[.06em] text-muted md:grid" aria-hidden="true">
              <span>Option</span><span>Price (optional)</span><span>{f.madeToOrder ? '' : 'Stock (optional)'}</span><span />
            </div>
            <ul className="m-0 grid list-none gap-2 p-0">
              {f.variantOptions.map((o, i) => <li key={i} className="grid grid-cols-2 gap-2 rounded-xl border border-line p-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_44px] md:items-start md:border-0 md:p-0">
                <div className="col-span-2 md:col-span-1"><label className="mb-1 block text-xs font-semibold text-muted md:sr-only" htmlFor={`opt-${i}-label`}>Option {i + 1}</label>
                  <input id={`opt-${i}-label`} className={inputClass} value={o.label} onChange={(e) => setOption(i, { label: e.target.value })} placeholder={['Small', 'Medium', 'Large'][i] || 'Option'} /></div>
                <div><label className="mb-1 block text-xs font-semibold text-muted md:sr-only" htmlFor={`opt-${i}-price`}>Price for option {i + 1}</label>
                  <MoneyInput id={`opt-${i}-price`} value={o.price} onChange={(v) => setOption(i, { price: v })} placeholder={f.price || 'Base price'} /></div>
                {!f.madeToOrder ? <div><label className="mb-1 block text-xs font-semibold text-muted md:sr-only" htmlFor={`opt-${i}-stock`}>Stock for option {i + 1}</label>
                  <input id={`opt-${i}-stock`} className={inputClass} inputMode="numeric" value={o.stock} onChange={(e) => setOption(i, { stock: e.target.value })} placeholder="Shared" /></div> : <span />}
                <button type="button" onClick={() => set('variantOptions', f.variantOptions.filter((_, j) => j !== i))} disabled={f.variantOptions.length === 1} aria-label={`Remove option ${i + 1}`}
                  className="vbx-btn-outline col-span-2 min-h-11 hover:border-danger hover:text-danger md:col-span-1 md:size-11 md:px-0"><Trash2 size={15} aria-hidden="true" /><span className="md:sr-only">Remove option</span></button>
              </li>)}
            </ul>
            {errs.variants && <p role="alert" className="m-0 text-xs font-semibold text-danger">{errs.variants}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button type="button" className="vbx-btn-outline" onClick={() => set('variantOptions', [...f.variantOptions, { label: '', price: '', stock: '' }])}><Plus size={15} aria-hidden="true" /> Add option</button>
              <small className="text-xs text-muted">Empty price uses the base price. Empty stock shares the product’s quantity.</small>
            </div>
          </div>}
        </Panel>

        <Panel title="Personalization" className="order-5 lg:order-none">
          <CheckRow checked={f.hasPers} onChange={(v) => set('hasPers', v)} label="Buyers can add personalization" hint="Names, initials, dates or a short message." />
          {f.hasPers && <div className="mt-4 grid gap-4">
            <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <Field label="Instructions for buyers">{(a) => <input id={a.id} className={inputClass} value={f.persLabel} onChange={(e) => set('persLabel', e.target.value)} placeholder="Name to engrave, up to 12 letters" />}</Field>
              <Field label="Character limit" hint="1 to 200">{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.persMax} onChange={(e) => set('persMax', e.target.value)} aria-describedby={a.describedBy} />}</Field>
            </div>
            <CheckRow checked={f.persRequired} onChange={(v) => set('persRequired', v)} label="Required" hint="Buyers must fill it in before adding the item to their bag." />
            <div className="rounded-xl bg-canvas p-3.5">
              <p className="m-0 text-[11px] font-bold uppercase tracking-[.1em] text-muted">Buyers will see</p>
              <p className="m-0 mt-2 text-sm font-semibold text-ink">Personalization <span className="font-normal text-muted">{f.persRequired ? '(required)' : '(optional)'}</span></p>
              <p className="m-0 mt-0.5 text-[13px] text-muted">{f.persLabel.trim() || 'Personalization'}. Personalized items are usually final sale, so please check spelling.</p>
              <div className="mt-2 flex h-11 items-center justify-end rounded-lg border border-outline bg-surface px-3 text-xs text-muted" aria-hidden="true">0/{Math.max(1, Math.min(200, Number(f.persMax) || 20))}</div>
            </div>
          </div>}
        </Panel>
      </div>

      <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
        <Panel title="Pricing & inventory" className="order-3 lg:order-none">
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Price (required)" error={errs.priceCents}>{(a) => <MoneyInput id={a.id} value={f.price} onChange={(v) => set('price', v)} placeholder="34.00" describedBy={a.describedBy} invalid={a.invalid} />}</Field>
              <Field label="Sale price" error={errs.salePriceCents} hint="Optional">{(a) => <MoneyInput id={a.id} value={f.salePrice} onChange={(v) => set('salePrice', v)} placeholder="29.00" describedBy={a.describedBy} invalid={a.invalid} />}</Field>
            </div>
            {f.madeToOrder ? <p className="m-0 text-sm text-muted">Made to order: no stock to track.</p>
              : perOptionStock ? <p className="m-0 text-sm text-muted">Stock is tracked per option under Variations.</p>
              : <Field label="Quantity in stock" error={errs.stock}>{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.stock} onChange={(e) => set('stock', e.target.value)} aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>}
            <div className="flex items-center justify-between gap-2 border-t border-line pt-3 text-sm"><span className="text-muted">Inventory</span><StatusPill status={inv.key} label={inv.label} /></div>
          </div>
        </Panel>

        <Panel title="Shipping details" className="order-6 lg:order-none">
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Ready in, min days" error={errs.processingDays}>{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.procMin} onChange={(e) => set('procMin', e.target.value)} placeholder="Shop default" aria-describedby={a.describedBy} aria-invalid={a.invalid || undefined} />}</Field>
              <Field label="Ready in, max days">{(a) => <input id={a.id} className={inputClass} inputMode="numeric" value={f.procMax} onChange={(e) => set('procMax', e.target.value)} placeholder="Shop default" />}</Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Packed weight (oz)">{(a) => <input id={a.id} className={inputClass} inputMode="decimal" value={f.weightOz} onChange={(e) => set('weightOz', e.target.value)} />}</Field>
              <Field label="Dimensions">{(a) => <input id={a.id} className={inputClass} value={f.dimensions} onChange={(e) => set('dimensions', e.target.value)} placeholder="4 × 4 × 5 in" />}</Field>
            </div>
            <small className="text-xs leading-relaxed text-muted">Leave processing days empty to use your shop’s default. Weight and size will be used for carrier rates when live shipping rates arrive.</small>
          </div>
        </Panel>

        <Panel title="Visibility" className="order-7 lg:order-none">
          <fieldset className="m-0 grid gap-2 border-0 p-0">
            <legend className="sr-only">Who can see this product</legend>
            {[['published', 'Published', 'Visible in your booth and in Shop All.'], ['draft', 'Draft', 'Hidden from buyers until you publish it.']].map(([v, l, h]) =>
              <label key={v} className={'flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 ' + (f.status === v ? 'border-vb-blue bg-vb-wash' : 'border-line hover:border-outline')}>
                <input type="radio" name="product-status" value={v} checked={f.status === v} onChange={() => set('status', v)} disabled={f.status === 'removed'} className="mt-0.5 size-[18px] shrink-0 accent-vb-blue" />
                <span><b className="block text-sm text-ink">{l}</b><small className="block text-xs text-muted">{h}</small></span>
              </label>)}
            {f.status === 'removed' && <p className="m-0 text-xs text-danger">VoxBooths removed this listing. Contact support to have it reviewed.</p>}
          </fieldset>
          <button className="vbx-btn mt-4 hidden w-full lg:inline-flex" type="submit" disabled={state.busy || !!uploading}>{saveLabel}</button>
        </Panel>
      </div>
    </div>

    {/* Phones and tablets: save stays in reach */}
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface px-4 py-3 pb-[calc(12px+env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(16,36,72,.08)] lg:hidden">
      <div className="mx-auto flex max-w-[720px] items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-sm text-muted" aria-live="polite">{state.saved ? 'Saved' : uploading ? 'Uploading…' : f.status === 'draft' ? 'Draft · hidden from buyers' : 'Published when saved'}</span>
        <button className="vbx-btn shrink-0" type="submit" disabled={state.busy || !!uploading}>{saveLabel}</button>
      </div>
    </div>
  </form>
}
