'use client'
// Marketplace Admin › Settings (settings:manage). GET /api/admin/settings and PUT /api/admin/settings with only the keys
// that changed: platformFeeRate (0–30%, validated by the API), foundingQuota, homeBanner and featuredProductIds.
// featuredSchedule holds timed home-page slots (lib/featured-schedule.ts in the API). Featured shops are set per shop in Sellers & verification; fallback tax rates aren't edited here.
import { useMemo, useState, type FormEvent } from 'react'
import { ArrowRight, Plus, X } from 'lucide-react'
import { can } from '@voxbazaar/shared'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert, Skeleton } from '../components/ui'
import { Media } from '../components/Cards'
import { useSession } from '../state/session'
import { formatCents } from '../lib/format'
import { href } from '../lib/router'
import { CheckRow, Field, PageHeader, Panel, StatusPill, inputClass } from '../seller/ui'
import { RequirePermission, SearchField, useAnnounce } from './ui'

const skip = () => Promise.resolve(null)
const pct = (rate: number) => String(+(rate * 100).toFixed(2))

export function AdminSettings() {
  return <RequirePermission perm="settings:manage" section="Settings"><SettingsPage /></RequirePermission>
}

function SettingsPage() {
  const res = useResource<any>(() => api.admin.settings(), [])
  // Lives above the form, which remounts with the saved values.
  const [notice, announce] = useAnnounce()
  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Marketplace settings" description="Fees, the Founding Makers program and what the home page features. Changes apply as soon as you save." />
    {notice}
    <Async resource={res} skeleton="list">{(st) => <SettingsForm key={JSON.stringify(st)} initial={st} onSaved={(next) => { res.setData(next); announce('Settings saved.') }} />}</Async>
  </div>
}

function SettingsForm({ initial, onSaved }: { initial: any; onSaved: (s: any) => void }) {
  const { user } = useSession()
  const start = useMemo(() => ({ fee: pct(initial.platformFeeRate), quota: String(initial.foundingQuota), banner: { enabled: false, title: '', body: '', linkText: '', linkUrl: '', ...initial.homeBanner }, featured: [...(initial.featuredProductIds || [])] as string[],
    schedule: [...(initial.featuredSchedule || [])] as Slot[],
    hold: { enabled: initial.payoutHold?.enabled === true, days: String(initial.payoutHold?.days ?? 14) } }), [initial])
  const [f, setF] = useState(start)
  const [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const errs = fieldErrors(error)
  const set = (patch: Partial<typeof f>) => { setF((x) => ({ ...x, ...patch })); setError(null) }
  const setB = (k: string, v: any) => set({ banner: { ...f.banner, [k]: v } })

  const changed = {
    platformFeeRate: f.fee.trim() !== start.fee, foundingQuota: f.quota.trim() !== start.quota,
    homeBanner: JSON.stringify(f.banner) !== JSON.stringify(start.banner), featuredProductIds: f.featured.join() !== start.featured.join(),
    featuredSchedule: JSON.stringify(f.schedule) !== JSON.stringify(start.schedule),
    payoutHold: f.hold.enabled !== start.hold.enabled || f.hold.days.trim() !== start.hold.days,
  }
  const dirty = Object.values(changed).some(Boolean)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    // Format checks only; the API validates the allowed ranges.
    const local = [
      changed.platformFeeRate && !/^\d+(\.\d{1,2})?$/.test(f.fee.trim()) && { field: 'platformFeeRate', message: 'Enter a percentage, like 5 or 4.5' },
      changed.foundingQuota && !/^\d+$/.test(f.quota.trim()) && { field: 'foundingQuota', message: 'Enter a whole number' },
      changed.payoutHold && !(/^\d+$/.test(f.hold.days.trim()) && +f.hold.days >= 1 && +f.hold.days <= 60) && { field: 'payoutHold.days', message: 'Enter a whole number of days from 1 to 60' },
      changed.homeBanner && f.banner.linkUrl && !/^\/(?!\/)/.test(f.banner.linkUrl.trim()) && { field: 'linkUrl', message: 'Use a VoxBooths path that starts with /, like /products' },
      changed.homeBanner && f.banner.enabled && !f.banner.title.trim() && { field: 'title', message: 'Add a title, or turn the banner off' },
    ].filter(Boolean)
    if (local.length) return setError({ message: 'Please check the highlighted fields.', details: local })
    const body: Record<string, unknown> = {}
    if (changed.platformFeeRate) body.platformFeeRate = Number((Number(f.fee) / 100).toFixed(4))
    if (changed.foundingQuota) body.foundingQuota = Number.parseInt(f.quota, 10)
    if (changed.homeBanner) body.homeBanner = { ...f.banner, title: f.banner.title.trim(), body: f.banner.body.trim(), linkText: f.banner.linkText.trim(), linkUrl: f.banner.linkUrl.trim() }
    if (changed.featuredProductIds) body.featuredProductIds = f.featured
    if (changed.featuredSchedule) body.featuredSchedule = f.schedule
    if (changed.payoutHold) body.payoutHold = { enabled: f.hold.enabled, days: Number.parseInt(f.hold.days, 10) }
    setBusy(true); setError(null)
    try { const next = await api.admin.saveSettings(body); onSaved(next) }
    catch (err) { setError(err); setBusy(false) }
  }

  return <form onSubmit={save} noValidate className="flex flex-col gap-5">
    {error && !Object.keys(errs).length && <FormAlert error={error} />}
    <Panel title="Fees & programs">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Platform fee" hint="Percent of each item’s price, 0–30%. Orders already placed keep the fee they were placed with." error={errs.platformFeeRate}>{({ id, describedBy, invalid }) =>
          <div className={'flex h-12 items-center rounded-xl border bg-surface focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue ' + (invalid ? 'border-danger' : 'border-outline')}>
            <input id={id} inputMode="decimal" value={f.fee} onChange={(e) => set({ fee: e.target.value })} aria-describedby={describedBy} aria-invalid={invalid || undefined} className="h-full min-w-0 flex-1 rounded-xl border-0 bg-transparent px-3.5 text-[16px] text-ink outline-none md:text-[15px]" />
            <span aria-hidden="true" className="pr-3.5 text-[15px] text-muted">%</span>
          </div>}</Field>
        <Field label="Founding Makers quota" hint="How many early shops get the Founding Maker badge." error={errs.foundingQuota}>{({ id, describedBy, invalid }) =>
          <input id={id} inputMode="numeric" value={f.quota} onChange={(e) => set({ quota: e.target.value })} aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass} />}</Field>
      </div>
    </Panel>

    <Panel title="New-seller payouts">
      <CheckRow checked={f.hold.enabled} onChange={(v) => set({ hold: { ...f.hold, enabled: v } })} label="Hold payouts for new sellers"
        hint="A new shop’s Stripe transfers wait until this many days after its first paid sale. Buyers are charged as usual; nothing is cancelled." />
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Field label="Hold length (days)" hint="1–60 days. Transfers whose hold has ended, or all held ones once the hold is off, are sent the next time transfer recovery runs." error={errs['payoutHold.days']}>{({ id, describedBy, invalid }) =>
          <input id={id} inputMode="numeric" value={f.hold.days} onChange={(e) => set({ hold: { ...f.hold, days: e.target.value } })} aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass} />}</Field>
      </div>
    </Panel>

    <Panel title="Home page banner">
      <CheckRow checked={!!f.banner.enabled} onChange={(v) => setB('enabled', v)} label="Show a banner at the top of the home page" hint="Use it for seasonal markets or announcements." />
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Field label="Title" hint={`${f.banner.title.length}/80`} error={errs.title}>{({ id, describedBy, invalid }) => <input id={id} value={f.banner.title} maxLength={80} onChange={(e) => setB('title', e.target.value)} placeholder="Holiday Market is open" aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass} />}</Field>
        <Field label="Text" hint={`${f.banner.body.length}/140`}>{({ id, describedBy }) => <input id={id} value={f.banner.body} maxLength={140} onChange={(e) => setB('body', e.target.value)} placeholder="Gifts from makers near you" aria-describedby={describedBy} className={inputClass} />}</Field>
        <Field label="Link text">{({ id }) => <input id={id} value={f.banner.linkText} maxLength={30} onChange={(e) => setB('linkText', e.target.value)} placeholder="Shop gifts" className={inputClass} />}</Field>
        <Field label="Link" hint="A page on VoxBooths, like /products?tags=personalized" error={errs.linkUrl}>{({ id, describedBy, invalid }) => <input id={id} value={f.banner.linkUrl} onChange={(e) => setB('linkUrl', e.target.value)} placeholder="/products?tags=personalized" aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass} />}</Field>
      </div>
      <p className="m-0 mb-2 mt-5 text-xs font-bold uppercase tracking-[.08em] text-muted">Preview</p>
      {f.banner.enabled && f.banner.title.trim()
        ? <div aria-hidden="true" className="overflow-hidden rounded-xl border border-line"><div className="vb-home-banner"><div className="vb-container"><b>{f.banner.title}</b>{f.banner.body && <span>{f.banner.body}</span>}{f.banner.linkUrl && <span className="underline">{f.banner.linkText || 'Learn more'} →</span>}</div></div></div>
        : <p className="m-0 rounded-xl bg-canvas px-4 py-4 text-sm text-muted">{f.banner.enabled ? 'Add a title to show the banner.' : 'The banner is off. Buyers don’t see it.'}</p>}
    </Panel>

    <FeaturedProducts value={f.featured} onChange={(featured) => set({ featured })} canList={can(user, 'products:moderate')} />
    <FeaturedSchedule value={f.schedule} onChange={(schedule) => set({ schedule })} canShops={can(user, 'sellers:read')} canProducts={can(user, 'products:moderate')} errors={errs} />
    <FeaturedShops ids={initial.featuredShopIds || []} canList={can(user, 'sellers:read')} />

    <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur md:mx-0 md:rounded-2xl md:border md:px-5">
      <span className="text-sm text-muted" aria-live="polite">{dirty ? 'You have unsaved changes.' : 'All changes saved.'}</span>
      <div className="flex gap-2">
        {dirty && <button type="button" className="vbx-btn-outline" onClick={() => { setF(start); setError(null) }}>Discard</button>}
        <button type="submit" className="vbx-btn" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save settings'}</button>
      </div>
    </div>
  </form>
}

/** Picks listings for the home page's featured row. The home page shows the live ones; their order isn't fixed. */
function FeaturedProducts({ value, onChange, canList }: { value: string[]; onChange: (ids: string[]) => void; canList: boolean }) {
  const res = useResource<any[] | null>(() => (canList ? api.admin.products({}) : skip()), [canList])
  const [q, setQ] = useState('')
  const byId = new Map((res.data || []).map((p) => [p.id, p]))
  const needle = q.trim().toLowerCase()
  const matches = needle ? (res.data || []).filter((p) => p.status === 'published' && !value.includes(p.id) && `${p.title} ${p.shop?.name} ${p.id}`.toLowerCase().includes(needle)).slice(0, 6) : []
  return <Panel title="Featured products">
    <p className="m-0 text-sm text-muted">Pick listings for the home page. With none picked, the home page shows newest arrivals. Only published listings from approved shops appear.</p>
    {value.length > 0 ? <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0">
      {value.map((id) => { const p = byId.get(id); return <li key={id} className="flex items-center gap-3 rounded-xl border border-line p-2.5">
        <Media className="size-12 shrink-0 overflow-hidden rounded-lg bg-photo" src={p?.images?.[0]} alt="" />
        <span className="min-w-0 flex-1 text-sm"><b className="block truncate text-ink">{p ? p.title : id}</b>
          <small className="block text-xs text-muted">{p ? `${p.shop?.name} · ${formatCents(p.salePriceCents ?? p.priceCents)}` : res.loading ? 'Loading…' : 'Listing not found'}</small>
          {p && p.status !== 'published' && <span className="mt-1 inline-block"><StatusPill status={p.status} label={`${p.status === 'removed' ? 'Removed' : 'Draft'} · not shown on home`} /></span>}</span>
        <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} className="btn-reset grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-danger"><X size={17} aria-hidden="true" /><span className="sr-only">Remove {p?.title || id} from featured</span></button>
      </li> })}
    </ul> : <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-4 text-sm text-muted">No products picked. The home page shows newest arrivals.</p>}
    {canList && <div className="mt-4">
      <SearchField label="Find a listing to feature" value={q} onChange={setQ} placeholder="Search published listings by title or shop" />
      {needle && <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0" aria-live="polite">
        {matches.length ? matches.map((p) => <li key={p.id}>
          <button type="button" onClick={() => { onChange([...value, p.id]); setQ('') }} className="btn-reset flex w-full items-center gap-3 rounded-xl border border-line bg-surface p-2.5 text-left text-sm hover:border-vb-blue">
            <Media className="size-10 shrink-0 overflow-hidden rounded-lg bg-photo" src={p.images?.[0]} alt="" />
            <span className="min-w-0 flex-1"><b className="block truncate text-ink">{p.title}</b><small className="text-xs text-muted">{p.shop?.name}</small></span>
            <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-vb-link"><Plus size={15} aria-hidden="true" />Add</span>
          </button>
        </li>) : <li className="rounded-xl bg-canvas px-4 py-3 text-sm text-muted">No published listings match.</li>}
      </ul>}
    </div>}
  </Panel>
}

/** Featured shops are switched per shop in Sellers & verification; this only shows the current picks. */
function FeaturedShops({ ids, canList }: { ids: string[]; canList: boolean }) {
  const res = useResource<any[] | null>(() => (canList ? api.admin.sellers({}) : skip()), [canList])
  const featured = (res.data || []).filter((s) => s.featured && s.status === 'approved')
  return <Panel title="Featured shops" action={<a href={href('/admin/sellers?status=approved')} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-vb-link no-underline hover:underline">Manage in Sellers <ArrowRight size={15} aria-hidden="true" /></a>}>
    <p className="m-0 text-sm text-muted">{ids.length ? `A fixed list of ${ids.length} ${ids.length === 1 ? 'shop' : 'shops'} is set for the home page and takes priority over the shops marked Featured.` : 'The home page shows approved shops marked Featured, along with Founding Makers, up to 6. Use “Feature on home” on a shop in Sellers & verification.'}</p>
    {canList && (res.data ? featured.length > 0 && <ul className="m-0 mt-3 flex list-none flex-wrap gap-2 p-0">
      {featured.map((s) => <li key={s.id} className="flex items-center gap-2 rounded-full border border-line py-1 pl-1 pr-3 text-sm"><Media className="size-7 overflow-hidden rounded-full bg-photo" src={s.logo} alt="" /><span className="text-ink">{s.name}</span></li>)}
    </ul> : <Skeleton variant="list" count={3} plain className="mt-3" />)}
  </Panel>
}

type Slot = { kind: 'shop' | 'product'; targetId: string; startsAt: string; endsAt: string }
const MAX_SLOTS = 24, MAX_DAYS = 90
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const slotState = (s: Slot, now: number) => (now < Date.parse(s.startsAt) ? 'Upcoming' : now < Date.parse(s.endsAt) ? 'Running' : 'Ended')

/** Timed home-page slots. A running slot shows ahead of the standing picks; times are entered in the browser's time zone. */
function FeaturedSchedule({ value, onChange, canShops, canProducts, errors }: { value: Slot[]; onChange: (v: Slot[]) => void; canShops: boolean; canProducts: boolean; errors: Record<string, string> }) {
  const shops = useResource<any[] | null>(() => (canShops ? api.admin.sellers({}) : skip()), [canShops])
  const products = useResource<any[] | null>(() => (canProducts ? api.admin.products({}) : skip()), [canProducts])
  const [kind, setKind] = useState<'shop' | 'product'>(canShops ? 'shop' : 'product')
  const [target, setTarget] = useState(''), [startsAt, setStartsAt] = useState(''), [endsAt, setEndsAt] = useState('')
  const [err, setErr] = useState<Record<string, string>>({})
  const options = kind === 'shop'
    ? (shops.data || []).filter((x) => x.status === 'approved').map((x) => ({ id: x.id, label: x.name }))
    : (products.data || []).filter((x) => x.status === 'published').map((x) => ({ id: x.id, label: `${x.title} · ${x.shop?.name ?? ''}` }))
  const name = (s: Slot) => (s.kind === 'shop' ? (shops.data || []).find((x) => x.id === s.targetId)?.name : (products.data || []).find((x) => x.id === s.targetId)?.title) || s.targetId
  const now = Date.now()
  const apiError = Object.entries(errors).find(([k]) => k.startsWith('featuredSchedule'))?.[1]

  const add = () => {
    const e: Record<string, string> = {}
    const a = Date.parse(startsAt), b = Date.parse(endsAt)
    if (!target) e.target = kind === 'shop' ? 'Choose a shop' : 'Choose a listing'
    if (!startsAt || !Number.isFinite(a)) e.startsAt = 'Enter a start date and time'
    if (!endsAt || !Number.isFinite(b)) e.endsAt = 'Enter an end date and time'
    else if (Number.isFinite(a) && b <= a) e.endsAt = 'The end must be after the start'
    else if (Number.isFinite(a) && b - a > MAX_DAYS * 86_400_000) e.endsAt = `A slot can run at most ${MAX_DAYS} days`
    if (value.length >= MAX_SLOTS) e.target = `Schedule at most ${MAX_SLOTS} featured slots`
    setErr(e)
    if (Object.keys(e).length) return
    onChange([...value, { kind, targetId: target, startsAt: new Date(a).toISOString(), endsAt: new Date(b).toISOString() }])
    setTarget(''); setStartsAt(''); setEndsAt('')
  }

  return <Panel title="Scheduled features">
    <p className="m-0 text-sm text-muted">Feature a shop or a listing on the home page for a set time, up to {MAX_DAYS} days. While a slot is running it appears first. Times use your computer’s time zone.</p>
    {apiError && <p role="alert" className="m-0 mt-3 text-sm font-semibold text-danger">{apiError}</p>}
    {value.length > 0 ? <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0" data-featured-schedule>
      {value.map((s, i) => { const st = slotState(s, now); return <li key={i} data-slot-state={st.toLowerCase()} className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-2.5">
        <span className="min-w-0 flex-1 text-sm"><b className="block truncate text-ink">{name(s)}</b>
          <small className="block text-xs text-muted">{s.kind === 'shop' ? 'Shop' : 'Listing'} · {when(s.startsAt)} – {when(s.endsAt)}</small></span>
        <StatusPill status={st === 'Running' ? 'published' : st === 'Upcoming' ? 'pending' : 'draft'} label={st} />
        <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} className="btn-reset grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-danger"><X size={17} aria-hidden="true" /><span className="sr-only">Remove {name(s)} from the schedule</span></button>
      </li> })}
    </ul> : <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-4 text-sm text-muted">Nothing scheduled.</p>}
    {(canShops || canProducts) && <div className="mt-4 grid gap-4 md:grid-cols-2">
      <Field label="Feature a">{({ id }) => <select id={id} value={kind} onChange={(e) => { setKind(e.target.value as any); setTarget(''); setErr({}) }} className={inputClass}>
        {canShops && <option value="shop">Shop</option>}{canProducts && <option value="product">Listing</option>}</select>}</Field>
      <Field label={kind === 'shop' ? 'Shop' : 'Listing'} error={err.target}>{({ id, describedBy, invalid }) => <select id={id} value={target} onChange={(e) => setTarget(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass}>
        <option value="">{(kind === 'shop' ? shops : products).loading ? 'Loading…' : kind === 'shop' ? 'Choose an approved shop' : 'Choose a published listing'}</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>}</Field>
      <Field label="Starts" error={err.startsAt}>{({ id, describedBy, invalid }) => <input id={id} type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass} />}</Field>
      <Field label="Ends" error={err.endsAt}>{({ id, describedBy, invalid }) => <input id={id} type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass} />}</Field>
      <div className="md:col-span-2"><button type="button" className="vbx-btn-outline" onClick={add}><Plus size={16} aria-hidden="true" /> Add to schedule</button></div>
    </div>}
  </Panel>
}
