'use client'
// Marketplace Admin › Bazaar Days: schedule about four Bazaar Days a month, publish or cancel them, and look after
// their booths. All data goes through src/lib/bazaarDays.ts (the Bazaar Day API). Times are entered and
// shown in ET; the API receives UTC. Confirmations are in-page dialogs, never browser alert/confirm.
import { useState, type FormEvent, type ReactNode } from 'react'
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, Plus, Tent } from 'lucide-react'
import { useResource } from '../lib/useResource'
import { Async, EmptyState } from '../components/ui'
import { href, navigate, useRoute } from '../lib/router'
import { formatDate } from '../lib/format'
import {
  BAZAAR_TIME_ZONE, EMPTY_FORM, LIMITS, PLANNED_PER_MONTH, STATUS_LABEL, addMonths, adminCancelBazaarDay, adminCreateBazaarDay, adminErrorMessage,
  adminGetBazaarDay, adminListBazaarDays, adminListBooths, adminPublishBazaarDay, adminUpdateBazaarDay, boothsLabel, canTransition,
  claimDeadline, dayWhen, formFromDay, monthKey, monthTitle, phaseAt, publishedCount, serverFieldErrors, slugify, validateForm,
  type AdminBazaarDay, type AdminBooth, type BazaarDayForm, type FormErrors,
} from '../lib/bazaarDays'
import { PageHeader, Panel, StatusPill, inputClass } from '../seller/ui'
import { ConfirmDialog, RequirePermission, useAnnounce } from './ui'

/** Bazaar Days are part of running the marketplace: the same permission as marketplace settings (Super Admin). */
export const BAZAAR_DAYS_PERMISSION = 'settings:manage'
const SECTION = 'Bazaar Days'
const STATUS_FILTERS = [{ key: '', label: 'All' }, { key: 'draft', label: 'Draft' }, { key: 'published', label: 'Published' }, { key: 'cancelled', label: 'Cancelled' }] as const
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

function StatusBadge({ day }: { day: Pick<AdminBazaarDay, 'status'> }) {
  return <StatusPill status={day.status === 'draft' ? 'not_started' : day.status} label={STATUS_LABEL[day.status]} />
}
function PhaseText({ day }: { day: AdminBazaarDay }) {
  const p = phaseAt(day)
  return <span className={p === 'live' ? 'font-semibold text-live-ink' : 'text-muted'}>{p === 'live' ? 'Live now' : p === 'ended' ? 'Ended' : 'Upcoming'}</span>
}

// ---------------- List ----------------
export function AdminBazaarDays() {
  return <RequirePermission perm={BAZAAR_DAYS_PERMISSION} section={SECTION}><BazaarDayList /></RequirePermission>
}

function BazaarDayList() {
  const { params } = useRoute()
  const month = MONTH.test(params.get('month') || '') ? params.get('month')! : monthKey()
  const status = STATUS_FILTERS.some((f) => f.key === params.get('status')) ? params.get('status')! : ''
  const go = (m: string, s: string) => navigate(`/admin/bazaar-days?month=${m}${s ? '&status=' + s : ''}`)
  const res = useResource<AdminBazaarDay[]>(() => adminListBazaarDays({ month, status: status || null }), [month, status])
  const all = useResource<AdminBazaarDay[]>(() => adminListBazaarDays({ month }), [month])
  const published = all.data ? publishedCount(all.data) : null
  const schedule = <a href={href('/admin/bazaar-days/new')} className="vbx-btn min-h-11 rounded-full no-underline"><Plus size={17} aria-hidden="true" />Schedule a Bazaar Day</a>

  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Bazaar Days" description="Schedule Bazaar Days, publish them for sellers, and look after their booths. All times are Eastern Time (ET)." actions={schedule} />
    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
      <div className="flex items-center gap-2" role="group" aria-label="Month">
        <button type="button" className="vbx-btn-outline size-11 rounded-full p-0" onClick={() => go(addMonths(month, -1), status)} aria-label={`Previous month, ${monthTitle(addMonths(month, -1))}`}><ChevronLeft size={18} aria-hidden="true" /></button>
        <h2 className="m-0 min-w-40 text-center font-sans text-[17px] font-semibold text-ink" aria-live="polite">{monthTitle(month)}</h2>
        <button type="button" className="vbx-btn-outline size-11 rounded-full p-0" onClick={() => go(addMonths(month, 1), status)} aria-label={`Next month, ${monthTitle(addMonths(month, 1))}`}><ChevronRight size={18} aria-hidden="true" /></button>
        {month !== monthKey() && <button type="button" className="vbx-chip min-h-11" onClick={() => go(monthKey(), status)}>This month</button>}
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        {STATUS_FILTERS.map((f) => <button key={f.key} type="button" className="vbx-chip min-h-11" aria-pressed={status === f.key} onClick={() => go(month, f.key)}>{f.label}</button>)}
      </div>
    </div>
    {published != null && published < PLANNED_PER_MONTH && <p className="m-0 flex items-start gap-2 rounded-xl bg-vb-wash px-3.5 py-3 text-sm text-[#114BAB]">
      <CalendarDays size={17} aria-hidden="true" className="mt-0.5 shrink-0" />{published} of {PLANNED_PER_MONTH} Bazaar Days published for {monthTitle(month)}. Voxlumedia plans 4 Bazaar Days per month.
    </p>}
    <Async resource={res} skeleton={{ variant: 'list', count: 4 }} errorTitle="Bazaar Days couldn’t load">
      {(days) => days.length ? <DayTable days={days} /> : <EmptyState compact icon={Tent}
        title={status ? `No ${STATUS_LABEL[status as 'draft']?.toLowerCase()} Bazaar Days this month` : 'No Bazaar Days scheduled for this month'}
        body="Bazaar Days are promoted market days. Approved shops claim a booth until the Bazaar Day is full."
        cta={{ label: 'Schedule a Bazaar Day', href: '/admin/bazaar-days/new' }} />}
    </Async>
  </div>
}

function DayTable({ days }: { days: AdminBazaarDay[] }) {
  const deadline = (d: AdminBazaarDay) => claimDeadline(d) ?? 'At the start'
  return <Panel>
    {/* Desktop and tablet: a table. Phone: cards. */}
    <div className="hidden overflow-x-auto md:block">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">Bazaar Days in this month</caption>
        <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
          <th scope="col" className="py-2.5 pr-3 font-semibold">Name</th><th scope="col" className="py-2.5 pr-3 font-semibold">When (ET)</th>
          <th scope="col" className="py-2.5 pr-3 font-semibold">Status</th><th scope="col" className="py-2.5 pr-3 font-semibold">Phase</th>
          <th scope="col" className="py-2.5 pr-3 font-semibold">Booths</th><th scope="col" className="py-2.5 pr-3 font-semibold">Claim deadline</th>
          <th scope="col" className="py-2.5 font-semibold"><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>{days.map((d) => <tr key={d.id} className="border-b border-line last:border-0">
          <td className="py-3 pr-3"><a href={href('/admin/bazaar-days/' + d.id)} className="font-semibold text-ink no-underline hover:underline">{d.name}</a>{d.theme && <span className="block text-muted">{d.theme}</span>}</td>
          <td className="py-3 pr-3">{dayWhen(d)}</td><td className="py-3 pr-3"><StatusBadge day={d} /></td><td className="py-3 pr-3"><PhaseText day={d} /></td>
          <td className="py-3 pr-3">{boothsLabel(d)}</td><td className="py-3 pr-3">{deadline(d)}</td>
          <td className="py-3 text-right"><div className="flex justify-end gap-2">
            <a href={href('/admin/bazaar-days/' + d.id)} className="vbx-btn-outline min-h-10 rounded-full px-3.5 no-underline" aria-label={`Edit ${d.name}`}>Edit</a>
            <a href={href(`/admin/bazaar-days/${d.id}?tab=booths`)} className="vbx-btn-outline min-h-10 rounded-full px-3.5 no-underline" aria-label={`Booths at ${d.name}`}>Booths</a>
          </div></td>
        </tr>)}</tbody>
      </table>
    </div>
    <ul className="m-0 flex list-none flex-col gap-3 p-0 md:hidden">{days.map((d) => <li key={d.id} className="rounded-xl border border-line p-3.5">
      <div className="flex items-start justify-between gap-2"><a href={href('/admin/bazaar-days/' + d.id)} className="font-semibold text-ink no-underline">{d.name}</a><StatusBadge day={d} /></div>
      {d.theme && <p className="m-0 text-sm text-muted">{d.theme}</p>}
      <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">When</dt><dd className="m-0">{dayWhen(d)}</dd>
        <dt className="text-muted">Phase</dt><dd className="m-0"><PhaseText day={d} /></dd>
        <dt className="text-muted">Booths</dt><dd className="m-0">{boothsLabel(d)}</dd>
        <dt className="text-muted">Claim by</dt><dd className="m-0">{deadline(d)}</dd>
      </dl>
      <div className="mt-3 flex gap-2">
        <a href={href('/admin/bazaar-days/' + d.id)} className="vbx-btn-outline min-h-11 flex-1 rounded-full no-underline" aria-label={`Edit ${d.name}`}>Edit</a>
        <a href={href(`/admin/bazaar-days/${d.id}?tab=booths`)} className="vbx-btn-outline min-h-11 flex-1 rounded-full no-underline" aria-label={`Booths at ${d.name}`}>Booths</a>
      </div>
    </li>)}</ul>
  </Panel>
}

// ---------------- New ----------------
export function AdminBazaarDayNew() {
  return <RequirePermission perm={BAZAAR_DAYS_PERMISSION} section={SECTION}><div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin › Bazaar Days" title="Schedule a Bazaar Day" description={<a className="font-semibold text-vb-link no-underline hover:underline" href={href('/admin/bazaar-days')}>← All Bazaar Days</a>} />
    <DayForm initial={EMPTY_FORM} existing={null} onSaved={(d, msg) => navigate(`/admin/bazaar-days/${d.id}?saved=${encodeURIComponent(msg)}`)} />
  </div></RequirePermission>
}

// ---------------- Detail (edit + booths) ----------------
export function AdminBazaarDayDetail({ id }: { id: string }) {
  return <RequirePermission perm={BAZAAR_DAYS_PERMISSION} section={SECTION}><Detail id={id} /></RequirePermission>
}

function Detail({ id }: { id: string }) {
  const { params } = useRoute()
  const tab = params.get('tab') === 'booths' ? 'booths' : 'details'
  const res = useResource<AdminBazaarDay>(() => adminGetBazaarDay(id), [id])
  const [notice, announce] = useAnnounce()
  const [cancelling, setCancelling] = useState(false)
  const saved = params.get('saved')
  const day = res.data
  const tabLink = (t: string, label: string) => <a href={href(`/admin/bazaar-days/${id}${t === 'booths' ? '?tab=booths' : ''}`)} aria-current={tab === t ? 'page' : undefined}
    className={'inline-flex min-h-11 items-center border-b-2 px-3 font-semibold no-underline ' + (tab === t ? 'border-vb-blue text-ink' : 'border-transparent text-muted hover:text-ink')}>{label}</a>

  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin › Bazaar Days" title={day?.name || 'Bazaar Day'} meta={day && <StatusBadge day={day} />}
      description={<a className="font-semibold text-vb-link no-underline hover:underline" href={href('/admin/bazaar-days' + (day ? '?month=' + monthKey(new Date(day.startsAt)) : ''))}>← All Bazaar Days</a>}
      actions={day && canTransition(day.status, 'cancelled') && <button type="button" className="vbx-btn-outline min-h-11 rounded-full border-danger text-danger" onClick={() => setCancelling(true)}>Cancel Bazaar Day</button>} />
    {saved && !notice.props.children && <p role="status" className="m-0 rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success">{saved}</p>}
    {notice}
    <nav aria-label="Bazaar Day sections" className="flex gap-1 border-b border-line">{tabLink('details', 'Details')}{tabLink('booths', day ? `Booths (${day.claimedCount})` : 'Booths')}</nav>
    <Async resource={res} skeleton="detail" errorTitle="This Bazaar Day isn’t available">
      {(d) => tab === 'booths'
        ? <BoothsTab day={d} />
        : d.status === 'cancelled'
          ? <Panel title="Cancelled"><p className="m-0 text-sm text-ink">This Bazaar Day was cancelled{d.cancelReason ? `: ${d.cancelReason}` : '. The reason is in the Audit log.'} Sellers see it as cancelled and can’t claim booths.</p><p className="m-0 mt-2 text-sm text-muted">{dayWhen(d)} · {boothsLabel(d)}</p></Panel>
          : <DayForm key={d.id + d.status} initial={formFromDay(d)} existing={d} onSaved={async (_d, msg) => { await res.reload(); announce(msg) }} />}
    </Async>
    {cancelling && day && <CancelDialog day={day} onClose={() => setCancelling(false)} onDone={async (msg) => { setCancelling(false); await res.reload(); announce(msg) }} />}
  </div>
}

// ---------------- Form ----------------
function DayForm({ initial, existing, onSaved }: { initial: BazaarDayForm; existing: AdminBazaarDay | null; onSaved: (day: AdminBazaarDay, message: string) => void | Promise<void> }) {
  const [f, setF] = useState(initial)
  const [slugTouched, setSlugTouched] = useState(!!existing)
  const [errors, setErrors] = useState<FormErrors>({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState<'' | 'save' | 'publish'>('')
  const set = (k: keyof BazaarDayForm, v: string) => setF((x) => ({ ...x, [k]: v, ...(k === 'name' && !slugTouched ? { slug: slugify(v) } : {}) }))
  const published = existing?.status === 'published'

  const submit = async (publish: boolean) => {
    const { errors: errs, input } = validateForm(f, existing)
    setErrors(errs); setFormError('')
    if (!input) { setFormError('Please check the highlighted fields.'); setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()); return }
    setBusy(publish ? 'publish' : 'save')
    try {
      let day = existing ? await adminUpdateBazaarDay(existing.id, input) : await adminCreateBazaarDay(input)
      if (publish && day.status === 'draft') day = await adminPublishBazaarDay(day.id)
      setBusy('')
      await onSaved(day, publish ? `${day.name} is published. Approved shops can claim booths now.` : existing ? 'Changes saved.' : `${day.name} is saved as a draft. Sellers can’t see it until you publish it.`)
    } catch (e: any) {
      setBusy('')
      const fieldErrs = serverFieldErrors(e)
      if (e?.status === 422 && Object.keys(fieldErrs).length) { setErrors(fieldErrs); setFormError('Please check the highlighted fields.') }
      else setFormError(adminErrorMessage(e))
    }
  }
  const onSubmit = (e: FormEvent) => { e.preventDefault(); submit(false) }

  return <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
    {published && <p className="m-0 flex items-start gap-2 rounded-xl bg-warn-wash px-3.5 py-3 text-sm text-warn">
      <AlertTriangle size={17} aria-hidden="true" className="mt-0.5 shrink-0" />This Bazaar Day is published. Sellers may already have booths ({existing!.claimedCount} claimed), so changes to the date or time affect them, and capacity can’t go below {existing!.claimedCount}.
    </p>}
    {formError && <p role="alert" className="m-0 rounded-xl bg-danger-wash px-3.5 py-3 text-sm font-semibold text-danger">{formError}</p>}
    <Panel title="About">
      <div className="grid gap-4 md:grid-cols-2">
        <TextField name="name" label="Name" value={f.name} error={errors.name} onChange={set} maxLength={LIMITS.name} />
        <TextField name="slug" label="Web address" hint={<>Lowercase letters, numbers and hyphens. {f.slug ? `/bazaar-days/${f.slug}` : 'Filled in from the name.'}</>} value={f.slug} error={errors.slug}
          onChange={(k, v) => { setSlugTouched(true); set(k, v.toLowerCase()) }} maxLength={LIMITS.slugMax} />
        <TextField name="theme" label="Theme (optional)" value={f.theme} error={errors.theme} onChange={set} maxLength={LIMITS.theme} />
        <TextField name="capacity" label="Booths (capacity)" type="number" value={f.capacity} error={errors.capacity} onChange={set}
          hint={existing && existing.status !== 'draft' ? `At least ${Math.max(1, existing.claimedCount)} (already claimed).` : 'How many shops can claim a booth.'} />
        <TextField name="description" label="Description (optional)" multiline className="md:col-span-2" value={f.description} error={errors.description} onChange={set} maxLength={LIMITS.description}
          hint={`${f.description.length}/${LIMITS.description} · Shown on the public Bazaar Day page: what to expect, where, and anything buyers should bring.`} />
      </div>
    </Panel>
    <Panel title="When (Eastern Time, ET)">
      <div className="grid gap-4 md:grid-cols-3">
        <TextField name="date" label="Date" type="date" value={f.date} error={errors.date} onChange={set} />
        <TextField name="startTime" label="Start time (ET)" type="time" value={f.startTime} error={errors.startTime} onChange={set} />
        <TextField name="endTime" label="End time (ET)" type="time" value={f.endTime} error={errors.endTime} onChange={set} />
        <TextField name="claimDate" label="Claims close on (optional)" type="date" value={f.claimDate} error={errors.claimDate} onChange={set} hint="Leave empty to allow claims until the start." />
        <TextField name="claimTime" label="Claims close at (ET)" type="time" value={f.claimTime} error={errors.claimTime} onChange={set} />
      </div>
      <p className="m-0 mt-3 text-sm text-muted">Times are saved in {BAZAAR_TIME_ZONE} and shown to sellers as ET.</p>
    </Panel>
    <div className="flex flex-wrap gap-2">
      {existing?.status !== 'published' && <button type="button" className="vbx-btn min-h-11 rounded-full px-5" disabled={!!busy} onClick={() => submit(true)}>{busy === 'publish' ? 'Publishing…' : existing ? 'Save and publish' : 'Publish'}</button>}
      <button type="submit" className={(published ? 'vbx-btn' : 'vbx-btn-outline') + ' min-h-11 rounded-full px-5'} disabled={!!busy}>{busy === 'save' ? 'Saving…' : existing ? 'Save changes' : 'Save as draft'}</button>
    </div>
  </form>
}

function TextField({ name, label, value, onChange, error, hint, type = 'text', multiline = false, maxLength, className = '' }: {
  name: keyof BazaarDayForm; label: string; value: string; onChange: (k: keyof BazaarDayForm, v: string) => void; error?: string; hint?: ReactNode
  type?: string; multiline?: boolean; maxLength?: number; className?: string
}) {
  const id = 'bd-' + name, hintId = hint ? id + '-hint' : undefined, errId = error ? id + '-err' : undefined
  const common = { id, name, value, maxLength, 'aria-invalid': error ? true : undefined, 'aria-describedby': [hintId, errId].filter(Boolean).join(' ') || undefined }
  return <div className={'flex flex-col gap-1.5 ' + className}>
    <label htmlFor={id} className="text-sm font-semibold text-ink">{label}</label>
    {multiline
      ? <textarea {...common} rows={4} onChange={(e) => onChange(name, e.target.value)} className={inputClass.replace('h-12', 'min-h-28') + ' resize-y py-3'} />
      : <input {...common} type={type} inputMode={type === 'number' ? 'numeric' : undefined} min={type === 'number' ? 1 : undefined} onChange={(e) => onChange(name, e.target.value)} className={inputClass} />}
    {hint && <small id={hintId} className="text-xs text-muted">{hint}</small>}
    {error && <small id={errId} className="text-xs font-semibold text-danger">{error}</small>}
  </div>
}

// ---------------- Cancel / remove booth (in-page dialogs) ----------------
function ReasonDialog({ title, intro, confirmLabel, onClose, onConfirm }: { title: string; intro: ReactNode; confirmLabel: string; onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [fieldError, setFieldError] = useState('')
  const confirm = async () => {
    if (!reason.trim()) { setFieldError('Enter a reason.'); return }
    setBusy(true); setError(''); setFieldError('')
    try { await onConfirm(reason.trim()) } catch (e: any) { setBusy(false); const fe = (e?.details || []).find((d: any) => d.field === 'reason'); if (fe) setFieldError(fe.message); else setError(adminErrorMessage(e)) }
  }
  return <ConfirmDialog title={title} onClose={onClose}
    actions={<><button type="button" className="vbx-btn-outline min-h-12" onClick={onClose} data-autofocus>Keep it</button>
      <button type="button" disabled={busy} onClick={confirm} className="vbx-btn border-danger bg-danger hover:border-danger hover:bg-[#951c2c]">{busy ? 'Saving…' : confirmLabel}</button></>}>
    <p className="m-0">{intro}</p>
    <label htmlFor="bd-reason" className="mt-3 block text-sm font-semibold text-ink">Reason (required)</label>
    <textarea id="bd-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? 'bd-reason-err' : undefined}
      className={inputClass.replace('h-12', 'min-h-24') + ' mt-1.5 resize-y py-3'} />
    {fieldError && <small id="bd-reason-err" role="alert" className="mt-1 block text-xs font-semibold text-danger">{fieldError}</small>}
    {error && <p role="alert" className="m-0 mt-3 rounded-lg bg-danger-wash px-3 py-2 text-sm text-danger">{error}</p>}
  </ConfirmDialog>
}

function CancelDialog({ day, onClose, onDone }: { day: AdminBazaarDay; onClose: () => void; onDone: (message: string) => void }) {
  return <ReasonDialog title={`Cancel ${day.name}?`} confirmLabel="Cancel Bazaar Day" onClose={onClose}
    intro={day.status === 'published' ? `Sellers see it as cancelled and can’t claim booths. ${day.claimedCount} shops have a booth; their booths end with it.` : 'This draft is closed and never shown to sellers.'}
    onConfirm={async (reason) => { await adminCancelBazaarDay(day.id, reason); onDone(`${day.name} was cancelled.`) }} />
}

function BoothsTab({ day }: { day: AdminBazaarDay }) {
  const res = useResource<AdminBooth[]>(() => adminListBooths(day.id), [day.id, day.claimedCount])
  return <Panel title={`${boothsLabel(day)} claimed`}>
    <Async resource={res} skeleton={{ variant: 'list', count: 4, plain: true }} errorTitle="Booths couldn’t load">
      {(booths) => booths.length
        ? <ul className="m-0 list-none p-0">{booths.map((b) => <li key={b.id} className={'flex min-h-14 flex-col gap-2 border-b border-line py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between ' + (b.status === 'withdrawn' ? 'text-muted' : '')}>
          <div className="min-w-0">
            <p className={'m-0 font-semibold ' + (b.status === 'withdrawn' ? 'text-muted line-through' : 'text-ink')}>{b.shopName}</p>
            <p className="m-0 text-sm text-muted">{b.city}, {b.state} · claimed {formatDate(b.claimedAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York', timeZoneName: 'short' })}</p>
            {b.status === 'withdrawn' && <p className="m-0 text-sm text-muted">Withdrawn by the seller</p>}
          </div>
          {b.status === 'withdrawn' && <StatusPill status="withdrawn" label="Withdrawn" />}
        </li>)}</ul>
        : <EmptyState compact icon={Tent} title="No booths claimed yet" body={day.status === 'draft' ? 'Publish this Bazaar Day so approved shops can claim booths.' : 'Approved shops can claim a booth from My Shop Dashboard.'} />}
    </Async>
    {/* Marketplace Admin can't remove a booth yet: the 0016 schema lets only the seller withdraw (API: 409 NOT_SUPPORTED). */}
    <p className="m-0 mt-3 text-sm text-muted">To free a booth, ask the seller to withdraw it from My Shop Dashboard. Removing booths from here isn’t available yet.</p>
  </Panel>
}
