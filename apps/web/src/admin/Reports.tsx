'use client'
// Marketplace Admin › Reports & reviews (reports:manage). Reports: GET /api/admin/reports (newest 500) and
// PATCH /api/admin/reports/:id { status: 'resolved' | 'dismissed' | 'open', note }. Reviews: GET /api/admin/reviews
// (newest 300) and PATCH /api/admin/reviews/:id { status: 'published' | 'removed' }. The reported listing or shop is
// looked up in the existing admin lists for context; acting on it uses the Listings and Sellers flows.
import { useRef, useState } from 'react'
import { ArrowRight, ExternalLink, Flag, MessageSquareText, Package, Store } from 'lucide-react'
import { can } from '@voxbazaar/shared'
import { api } from '../api'
import { useResource, fieldErrors, type Resource } from '../lib/useResource'
import { Async, FormAlert, Skeleton, statusLabel } from '../components/ui'
import { Media } from '../components/Cards'
import { ReviewPhotos, Stars } from '../components/Reviews'
import { useSession } from '../state/session'
import { formatCents, formatDate } from '../lib/format'
import { href } from '../lib/router'
import { PageHeader, Panel, StatusPill, inputClass } from '../seller/ui'
import { ModerateDialog } from './Listings'
import { ConfirmDialog, RequirePermission, SearchField, SidePanel, useAnnounce } from './ui'

const skip = () => Promise.resolve(null)
const STATUS_TABS: [string, string][] = [['open', 'Open'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed'], ['all', 'All']]
const TYPE: Record<string, { label: string; icon: any }> = { product: { label: 'Listing', icon: Package }, shop: { label: 'Shop', icon: Store }, review: { label: 'Review', icon: MessageSquareText } }
const dateTime = { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' } as const
const SHOP_STATUS: Record<string, string> = { approved: 'Approved', pending: 'Awaiting review', suspended: 'Suspended', rejected: 'Rejected' }

export function AdminReports() {
  return <RequirePermission perm="reports:manage" section="Reports & reviews"><ReportsPage /></RequirePermission>
}

function ReportsPage() {
  const [view, setView] = useState<'reports' | 'reviews'>('reports')
  const reports = useResource<any[]>(() => api.admin.reports(), [])
  const openCount = reports.data?.filter((r) => r.status === 'open').length
  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Reports & reviews" description="Listings, shops and reviews flagged by buyers. Aim to review each report within 2 business days." />
    <div role="group" aria-label="Choose what to review" className="flex gap-1 self-start rounded-xl border border-line bg-surface p-1">
      {([['reports', 'Reports', openCount], ['reviews', 'Reviews', null]] as const).map(([k, l, n]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}
        className={'btn-reset inline-flex min-h-10 items-center gap-2 rounded-lg px-4 text-sm font-semibold ' + (view === k ? 'bg-vb-blue text-white' : 'text-ink-soft hover:bg-canvas')}>
        {l}{n != null && n > 0 && <span className={'rounded-full px-1.5 text-xs ' + (view === k ? 'bg-surface/20' : 'bg-warn-wash text-warn')}>{n}<span className="sr-only"> open</span></span>}
      </button>)}
    </div>
    {view === 'reports' ? <ReportList res={reports} /> : <ReviewList />}
  </div>
}

function ReportList({ res }: { res: Resource<any[]> }) {
  const { user } = useSession()
  const canListings = can(user, 'products:moderate'), canSellers = can(user, 'sellers:read')
  // Context for the review panel: loaded once from the existing admin lists the role may read.
  const listings = useResource<any[] | null>(() => (canListings ? api.admin.products({}) : skip()), [canListings])
  const shops = useResource<any[] | null>(() => (canSellers ? api.admin.sellers({}) : skip()), [canSellers])
  const reviews = useResource<any[]>(() => api.admin.reviews(), [])
  const [tab, setTab] = useState('open'), [type, setType] = useState(''), [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [notice, announce] = useAnnounce()
  return <>
    {notice}
    <Async resource={res} skeleton="list">{(list) => {
      const counts = Object.fromEntries(STATUS_TABS.map(([k]) => [k, k === 'all' ? list.length : list.filter((r) => r.status === k).length]))
      const needle = q.trim().toLowerCase()
      const shown = list.filter((r) => tab === 'all' || r.status === tab).filter((r) => !type || r.targetType === type)
        .filter((r) => !needle || [r.target, r.reason, r.details, r.reporter, r.id].join(' ').toLowerCase().includes(needle))
      const open = list.find((r) => r.id === openId)
      return <>
        <Panel>
          <div className="flex flex-col gap-3">
            <div role="group" aria-label="Filter reports by status" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
              {STATUS_TABS.map(([k, l]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className="vbx-chip shrink-0">{l}<span className="text-xs font-medium opacity-75">{counts[k]}</span></button>)}
            </div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,200px)]">
              <SearchField label="Search reports" value={q} onChange={setQ} placeholder="Search item, reason or reporter" />
              <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter by reported item" className={inputClass.replace('h-12', 'h-11')}>
                <option value="">All items</option><option value="product">Listings</option><option value="shop">Shops</option><option value="review">Reviews</option>
              </select>
            </div>
          </div>
          <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{shown.length} of {list.length} reports</p>
          {shown.length === 0 ? <div className="mt-3 flex flex-col items-center gap-2 rounded-xl bg-canvas px-4 py-8 text-center text-sm text-muted">
            <Flag size={22} aria-hidden="true" /><b className="text-ink">{tab === 'open' && !needle && !type ? 'No open reports' : 'No reports match this view'}</b>
            {tab === 'open' && !needle && !type && <span>Reports from buyers show up here.</span>}
          </div> : <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
            {shown.map((r) => { const T = TYPE[r.targetType] || TYPE.product; return <li key={r.id} className="flex flex-col gap-3 rounded-xl border border-line p-3.5 md:flex-row md:items-center">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-vb-wash text-vb-blue-text max-md:hidden"><T.icon size={18} aria-hidden="true" /></span>
              <div className="min-w-0 flex-1">
                <small className="block text-xs font-bold uppercase tracking-[.08em] text-muted">{T.label} · {formatDate(r.at)}</small>
                <b className="block break-words text-ink">{r.target}</b>
                <p className="m-0 text-sm text-ink-soft"><span className="font-semibold">{r.reason}</span>{r.details ? <span className="text-muted"> · {r.details.length > 140 ? r.details.slice(0, 140) + '…' : r.details}</span> : ''}</p>
              </div>
              <div className="flex shrink-0 items-center justify-between gap-3 md:justify-end">
                <StatusPill status={r.status} />
                <button type="button" className={(r.status === 'open' ? 'vbx-btn' : 'vbx-btn-outline') + ' min-h-10'} onClick={() => setOpenId(r.id)}>{r.status === 'open' ? 'Review' : 'Details'}<span className="sr-only"> report about {r.target}</span></button>
              </div>
            </li> })}
          </ul>}
        </Panel>
        {open && <ReportPanel report={open} listing={listings.data?.find((p) => p.id === open.targetId)} shop={shops.data?.find((s) => s.id === open.targetId)} review={reviews.data?.find((x) => x.id === open.targetId)}
          canListings={canListings} contextLoading={listings.loading || shops.loading || reviews.loading}
          onClose={() => setOpenId(null)} onContextChanged={() => { listings.reload(); reviews.reload() }}
          onDone={(msg) => { setOpenId(null); announce(msg); res.reload() }} />}
      </>
    }}</Async>
  </>
}

function ReportPanel({ report: r, listing, shop, review, canListings, contextLoading, onClose, onContextChanged, onDone }: {
  report: any; listing?: any; shop?: any; review?: any; canListings: boolean; contextLoading: boolean; onClose: () => void; onContextChanged: () => void; onDone: (msg: string) => void
}) {
  const [outcome, setOutcome] = useState<'resolved' | 'dismissed' | 'open' | null>(null)
  const [moderate, setModerate] = useState<'removed' | 'published' | null>(null)
  const [toggleReview, setToggleReview] = useState(false)
  const [msg, setMsg] = useState('')
  // The button that opened a moderation dialog changes after the update, so focus moves to the result message.
  const msgRef = useRef<HTMLParagraphElement>(null)
  const done = (text: string) => { setMsg(text); onContextChanged(); setTimeout(() => msgRef.current?.focus(), 60) }
  const T = TYPE[r.targetType] || TYPE.product
  const missing = !contextLoading && <p className="m-0 rounded-xl bg-canvas px-3 py-3 text-muted">This {T.label.toLowerCase()} wasn’t found. It may have been deleted, or it isn’t among the items your role can load.</p>
  return <SidePanel title={`Report about ${T.label.toLowerCase()}`} subtitle={`${r.id} · ${formatDate(r.at, dateTime)}`} onClose={onClose}
    footer={r.status === 'open'
      ? <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" className="vbx-btn-outline" onClick={() => setOutcome('dismissed')}>Dismiss report</button><button type="button" className="vbx-btn" onClick={() => setOutcome('resolved')}>Mark resolved</button></div>
      : <div className="flex justify-end"><button type="button" className="vbx-btn-outline" onClick={() => setOutcome('open')}>Reopen report</button></div>}>
    <div className="flex flex-col gap-5 text-sm">
      {msg && <p ref={msgRef} tabIndex={-1} role="status" className="m-0 outline-offset-2 rounded-xl bg-success-wash px-4 py-3 font-semibold text-success">{msg}</p>}
      <section aria-labelledby="rp-report">
        <h3 id="rp-report" className="m-0 mb-2 font-sans text-[13px] font-bold uppercase tracking-[.08em] text-muted">What was reported</h3>
        <div className="flex flex-wrap items-center gap-2"><StatusPill status={r.status} /><b className="text-ink">{r.reason}</b></div>
        {r.details ? <p className="m-0 mt-2 whitespace-pre-line break-words rounded-xl bg-canvas px-3 py-2.5 text-ink-soft">{r.details}</p> : <p className="m-0 mt-2 text-muted">No details given.</p>}
        <p className="m-0 mt-2 text-xs text-muted">Reported by <span className="break-all">{r.reporter === 'anonymous' ? 'a signed-out visitor' : r.reporter}</span></p>
        {r.status !== 'open' && <div className="mt-3 rounded-xl border border-line px-3 py-2.5"><b className="block text-ink">Outcome: {statusLabel(r.status)}</b><span className="text-ink-soft">{r.note || 'No note was added.'}</span></div>}
      </section>

      <section aria-labelledby="rp-target">
        <h3 id="rp-target" className="m-0 mb-2 font-sans text-[13px] font-bold uppercase tracking-[.08em] text-muted">Reported {T.label.toLowerCase()}</h3>
        {contextLoading && <Skeleton variant="list" count={2} plain />}
        {r.targetType === 'product' && (listing ? <div className="rounded-xl border border-line p-3">
          <div className="flex gap-3"><Media className="size-16 shrink-0 overflow-hidden rounded-lg bg-photo" src={listing.images?.[0]} alt="" />
            <div className="min-w-0"><b className="block text-ink">{listing.title}</b><small className="block text-xs text-muted">{listing.shop?.name} · {formatCents(listing.salePriceCents ?? listing.priceCents)}</small>
              <span className="mt-1.5 inline-block"><StatusPill status={listing.status} /></span>{listing.status === 'removed' && listing.moderationReason && <small className="mt-1 block text-xs text-danger">{listing.moderationReason}</small>}</div></div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            {listing.status === 'published' ? <a className="inline-flex min-h-11 items-center gap-1 font-semibold text-vb-link underline" href={href('/product/' + listing.slug)} target="_blank" rel="noopener">View listing <ExternalLink size={13} aria-hidden="true" /></a> : <span />}
            {canListings && listing.status === 'published' && <button type="button" className="vbx-btn-outline min-h-10 text-danger hover:border-danger hover:text-danger" onClick={() => setModerate('removed')}>Remove listing</button>}
            {canListings && listing.status === 'removed' && <button type="button" className="vbx-btn-outline min-h-10" onClick={() => setModerate('published')}>Restore listing</button>}
          </div>
        </div> : missing)}
        {r.targetType === 'shop' && (shop ? <div className="rounded-xl border border-line p-3">
          <div className="flex items-center gap-3"><Media className="size-12 shrink-0 overflow-hidden rounded-lg bg-photo" src={shop.logo} alt="" />
            <div className="min-w-0"><b className="block text-ink">{shop.name}</b><small className="block text-xs text-muted">{shop.city}, {shop.state}</small></div></div>
          <div className="mt-2.5 flex flex-wrap gap-1.5"><StatusPill status={shop.status} label={SHOP_STATUS[shop.status] || shop.status} /><StatusPill status={shop.verificationDetail?.status || 'not_started'} /></div>
          <a href={href(`/admin/sellers?status=${shop.status}`)} className="mt-3 inline-flex min-h-11 items-center gap-1 font-semibold text-vb-link no-underline hover:underline">Suspend or review in Sellers & verification <ArrowRight size={15} aria-hidden="true" /></a>
        </div> : missing)}
        {r.targetType === 'review' && (review ? <div className="rounded-xl border border-line p-3">
          <div className="flex flex-wrap items-center gap-2"><Stars value={review.rating} label={false} /><b className="text-ink">{review.authorName}</b><StatusPill status={review.status} /></div>
          <small className="mt-1 block text-xs text-muted">{review.productTitle} · {formatDate(review.createdAt)}</small>
          {review.body && <p className="m-0 mt-2 whitespace-pre-line break-words text-ink-soft">{review.body}</p>}
          <ReviewPhotos photos={review.photos} author={review.authorName} />
          <div className="mt-3 flex justify-end"><button type="button" className={'vbx-btn-outline min-h-10 ' + (review.status === 'removed' ? '' : 'text-danger hover:border-danger hover:text-danger')} onClick={() => setToggleReview(true)}>{review.status === 'removed' ? 'Restore review' : 'Remove review'}</button></div>
        </div> : missing)}
        <p className="m-0 mt-2 text-xs text-muted">Acting on the item doesn’t close the report. Mark it resolved when you’re done.</p>
      </section>
    </div>
    {outcome && <OutcomeDialog report={r} status={outcome} onClose={() => setOutcome(null)} onDone={(text) => { setOutcome(null); onDone(text) }} />}
    {moderate && listing && <ModerateDialog p={listing} status={moderate} onClose={() => setModerate(null)} onDone={(text) => { setModerate(null); done(text) }} />}
    {toggleReview && review && <ReviewDialog review={review} onClose={() => setToggleReview(false)} onDone={(text) => { setToggleReview(false); done(text) }} />}
  </SidePanel>
}

function OutcomeDialog({ report: r, status, onClose, onDone }: { report: any; status: 'resolved' | 'dismissed' | 'open'; onClose: () => void; onDone: (msg: string) => void }) {
  const [note, setNote] = useState(r.status === 'open' ? '' : r.note || ''), [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const copy = { resolved: ['Mark this report resolved?', 'Use this when the problem was fixed, for example the listing was removed or the seller corrected it.', 'Mark resolved'], dismissed: ['Dismiss this report?', 'Use this when nothing breaks marketplace policy.', 'Dismiss report'], open: ['Reopen this report?', 'It moves back to the Open queue.', 'Reopen report'] }[status]
  const confirm = async () => {
    setBusy(true); setError(null)
    try { await api.admin.resolveReport(r.id, { status, note: note.trim() }); onDone(status === 'open' ? `The report about “${r.target}” is open again.` : `The report about “${r.target}” was ${status === 'resolved' ? 'marked resolved' : 'dismissed'}.`) }
    catch (e) { setError(e); setBusy(false) }
  }
  const errs = fieldErrors(error)
  return <ConfirmDialog title={copy[0]} onClose={onClose}
    actions={<><button type="button" className="vbx-btn-outline min-h-12" onClick={onClose} data-autofocus>Cancel</button><button type="button" className="vbx-btn" disabled={busy} onClick={confirm}>{busy ? 'Saving…' : copy[2]}</button></>}>
    <p className="m-0">{copy[1]}</p>
    {status !== 'open' && <>
      <label htmlFor="report-note" className="mt-3 block text-sm font-semibold text-ink">Note for staff (optional)</label>
      <textarea id="report-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} placeholder="What you checked and what you did" className="mt-1.5 w-full rounded-xl border border-outline bg-surface px-3.5 py-2.5 text-[16px] text-ink md:text-[15px]" />
      <small className="block text-xs">Only Marketplace Admin staff see this note. The reporter isn’t notified.</small>
    </>}
    {error && <div className="mt-3"><FormAlert error={errs.status ? { message: errs.status } : error} /></div>}
  </ConfirmDialog>
}

function ReviewDialog({ review: r, onClose, onDone }: { review: any; onClose: () => void; onDone: (msg: string) => void }) {
  const removing = r.status !== 'removed'
  const [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const confirm = async () => {
    setBusy(true); setError(null)
    try { await api.admin.moderateReview(r.id, { status: removing ? 'removed' : 'published' }); onDone(removing ? `${r.authorName}’s review was removed.` : `${r.authorName}’s review is visible again.`) }
    catch (e) { setError(e); setBusy(false) }
  }
  return <ConfirmDialog title={removing ? 'Remove this review?' : 'Restore this review?'} onClose={onClose}
    actions={<><button type="button" className="vbx-btn-outline min-h-12" onClick={onClose} data-autofocus>Cancel</button>
      <button type="button" disabled={busy} onClick={confirm} className={removing ? 'vbx-btn border-danger bg-danger hover:border-danger hover:bg-danger-fill' : 'vbx-btn'}>{busy ? 'Saving…' : removing ? 'Remove review' : 'Restore review'}</button></>}>
    <div className="rounded-xl border border-line p-3"><div className="flex flex-wrap items-center gap-2"><Stars value={r.rating} label={false} /><b className="text-ink">{r.authorName}</b></div>
      <small className="block text-xs">{r.productTitle}</small>{r.body && <p className="m-0 mt-1.5 line-clamp-4 text-ink-soft">{r.body}</p>}</div>
    <p className="m-0 mt-3">{removing ? 'Buyers will no longer see this review.' : 'Buyers will see this review again.'}</p>
    {error && <div className="mt-3"><FormAlert error={error} /></div>}
  </ConfirmDialog>
}

const REVIEW_TABS: [string, string][] = [['published', 'Published'], ['removed', 'Removed'], ['all', 'All']]
function ReviewList() {
  const res = useResource<any[]>(() => api.admin.reviews(), [])
  const [tab, setTab] = useState('published'), [q, setQ] = useState('')
  const [target, setTarget] = useState<any>(null)
  const [notice, announce] = useAnnounce()
  return <>
    {notice}
    <Async resource={res} skeleton="list">{(list) => {
      const counts = Object.fromEntries(REVIEW_TABS.map(([k]) => [k, k === 'all' ? list.length : list.filter((r) => r.status === k).length]))
      const needle = q.trim().toLowerCase()
      const shown = list.filter((r) => tab === 'all' || r.status === tab).filter((r) => !needle || [r.authorName, r.productTitle, r.body].join(' ').toLowerCase().includes(needle))
      return <Panel>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div role="group" aria-label="Filter reviews by status" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
            {REVIEW_TABS.map(([k, l]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className="vbx-chip shrink-0">{l}<span className="text-xs font-medium opacity-75">{counts[k]}</span></button>)}
          </div>
          <SearchField label="Search reviews" value={q} onChange={setQ} placeholder="Search buyer, listing or text" className="md:w-72" />
        </div>
        <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{shown.length} of {list.length} reviews{list.length >= 300 ? ' (newest 300)' : ''}</p>
        {shown.length === 0 ? <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">{list.length ? 'No reviews match this view.' : 'No reviews yet. Verified-purchase reviews appear here.'}</p>
          : <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
            {shown.map((r) => <li key={r.id} className="rounded-xl border border-line p-3.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><Stars value={r.rating} label={false} /><b className="text-ink">{r.authorName}</b><small className="text-xs text-muted">{formatDate(r.createdAt)}</small><span className="ml-auto"><StatusPill status={r.status} /></span></div>
              <small className="mt-0.5 block text-xs text-muted">{r.productTitle}</small>
              {r.body && <p className="m-0 mt-2 whitespace-pre-line break-words text-sm text-ink-soft">{r.body}</p>}
              <ReviewPhotos photos={r.photos} author={r.authorName} />
              {r.reply && <p className="m-0 mt-2 rounded-lg bg-canvas px-3 py-2 text-xs text-ink-soft"><b>Seller reply:</b> {r.reply}</p>}
              <div className="mt-3 flex justify-end"><button type="button" className={'vbx-btn-outline min-h-10 ' + (r.status === 'removed' ? '' : 'text-danger hover:border-danger hover:text-danger')} onClick={() => setTarget(r)}>{r.status === 'removed' ? 'Restore' : 'Remove'}<span className="sr-only"> review by {r.authorName}</span></button></div>
            </li>)}
          </ul>}
        {target && <ReviewDialog review={target} onClose={() => setTarget(null)} onDone={(text) => { setTarget(null); announce(text); res.reload() }} />}
      </Panel>
    }}</Async>
  </>
}
