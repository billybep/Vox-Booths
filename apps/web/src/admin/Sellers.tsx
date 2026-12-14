'use client'
// Marketplace Admin › Sellers & verification. Reads GET /api/admin/sellers (sellers:read) and changes a shop with
// PATCH /api/admin/sellers/:id { status, reason } or { featured } (sellers:review), exactly as before.
// The API requires a reason for rejecting or suspending and emails the seller on every status change.
import { useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ExternalLink, Search, Star, Store } from 'lucide-react'
import { can } from '@voxbazaar/shared'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, EmptyState, FormAlert, statusLabel } from '../components/ui'
import { Media } from '../components/Cards'
import { useSession } from '../state/session'
import { formatDate } from '../lib/format'
import { href, useRoute } from '../lib/router'
import { PageHeader, Panel, StatusPill, inputClass, payoutStatusLabel } from '../seller/ui'
import { ConfirmDialog, SidePanel } from './ui'
import { ShopImagesPanel } from './ImageEditors'
import { missingBoothText } from '../lib/booth-profile'

const TABS: [string, string][] = [['pending', 'Awaiting review'], ['approved', 'Approved'], ['suspended', 'Suspended'], ['rejected', 'Rejected'], ['all', 'All']]
const SHOP_LABEL: Record<string, string> = { approved: 'Approved', pending: 'Awaiting review', suspended: 'Suspended', rejected: 'Rejected' }
type Action = { kind: 'approved' | 'rejected' | 'suspended' | 'feature' | 'unfeature'; shop: any }
const ACTION_COPY: Record<Action['kind'], { verb: string; done: string; danger?: boolean; needsReason?: boolean }> = {
  approved: { verb: 'Approve', done: 'approved. Their booth is live and they were emailed.' },
  rejected: { verb: 'Reject', done: 'rejected. They were emailed the reason.', danger: true, needsReason: true },
  suspended: { verb: 'Suspend', done: 'suspended. Their booth is hidden and they were emailed the reason.', danger: true, needsReason: true },
  feature: { verb: 'Feature on home', done: 'is now featured on the home page.' },
  unfeature: { verb: 'Remove from home', done: 'is no longer featured on the home page.' },
}

export function AdminSellers() {
  const { user } = useSession()
  const canReview = can(user, 'sellers:review')
  const { params } = useRoute()
  const res = useResource<any[]>(() => api.admin.sellers({}), [])
  const [tab, setTab] = useState(params.get('status') || 'pending')
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  // The row that opened the dialog may move to another tab, so focus lands on the result message.
  const noticeRef = useRef<HTMLParagraphElement>(null)
  const announce = (msg: string) => { setNotice(msg); setTimeout(() => noticeRef.current?.focus(), 60) }
  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Sellers & verification" description={canReview ? 'Review new booths and their verification details, approve them, or suspend shops that break policy.' : 'View sellers and their verification status. Your role can’t approve or suspend shops.'} />
    <p ref={noticeRef} tabIndex={-1} role="status" className={'m-0 rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success outline-offset-2 ' + (notice ? '' : 'sr-only')}>{notice}</p>
    <Async resource={res} skeleton="list">{(list) => {
      const counts = Object.fromEntries(TABS.map(([k]) => [k, k === 'all' ? list.length : list.filter((s) => s.status === k).length]))
      const needle = q.trim().toLowerCase()
      const shown = list.filter((s) => tab === 'all' || s.status === tab).filter((s) => !needle || [s.name, s.owner?.email, s.owner?.fullName, s.city, s.category].join(' ').toLowerCase().includes(needle))
      const open = list.find((s) => s.id === openId)
      return <>
        <Panel>
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div role="group" aria-label="Filter sellers by status" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
              {TABS.map(([k, l]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className="vbx-chip shrink-0">{l}<span className="text-xs font-medium opacity-75">{counts[k]}</span></button>)}
            </div>
            <label className="flex h-11 items-center gap-2 rounded-xl border border-outline bg-surface px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue md:w-72">
              <Search size={17} aria-hidden="true" className="shrink-0 text-muted" /><span className="sr-only">Search sellers</span>
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search shop, owner or email" className="h-full min-w-0 flex-1 border-0 bg-transparent text-[15px] outline-none" />
            </label>
          </div>
          <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{shown.length} of {list.length} sellers</p>
          {!list.length ? <EmptyState compact className="mt-3" icon={Store} title="No sellers yet" body="Shops appear here when makers apply through Open Your Shop. New applications wait under Awaiting review." /> : shown.length === 0 ? <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">{tab === 'pending' && !needle ? 'No applications waiting for review.' : 'No sellers match this view.'}</p> : <>
            <div className="mt-2 hidden overflow-x-auto lg:block">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">Sellers</caption>
                <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
                  <th scope="col" className="py-2 pr-3 font-semibold">Shop</th><th scope="col" className="py-2 pr-3 font-semibold">Owner</th><th scope="col" className="py-2 pr-3 font-semibold">Booth</th>
                  <th scope="col" className="py-2 pr-3 font-semibold">Verification</th><th scope="col" className="py-2 pr-3 font-semibold">Payouts</th><th scope="col" className="py-2"><span className="sr-only">Actions</span></th>
                </tr></thead>
                <tbody>{shown.map((s) => <tr key={s.id} className="border-b border-line last:border-0">
                  <td className="py-3 pr-3"><div className="flex items-center gap-3"><Media className="size-11 shrink-0 overflow-hidden rounded-lg bg-photo" src={s.logo} alt="" />
                    <span className="min-w-0"><b className="block text-ink">{s.name}</b><small className="block text-xs text-muted">{[s.category, `${s.city}, ${s.state}`, s.founding && 'Founding Maker', s.featured && 'Featured'].filter(Boolean).join(' · ')}</small></span></div></td>
                  <td className="py-3 pr-3"><span className="block text-ink">{s.owner?.fullName}</span><small className="block break-all text-xs text-muted">{s.owner?.email}</small></td>
                  <td className="py-3 pr-3"><StatusPill status={s.status} label={SHOP_LABEL[s.status] || s.status} /></td>
                  <td className="py-3 pr-3"><StatusPill status={s.verificationDetail?.status || 'not_started'} /></td>
                  <td className="py-3 pr-3"><StatusPill status={s.payoutStatus || 'not_connected'} label={payoutStatusLabel(s.payoutStatus)} /></td>
                  <td className="py-3 text-right"><button type="button" className="vbx-btn-outline min-h-10" onClick={() => setOpenId(s.id)}>{canReview && s.status === 'pending' ? 'Review' : 'Details'}<span className="sr-only"> for {s.name}</span></button></td>
                </tr>)}</tbody>
              </table>
            </div>
            <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0 lg:hidden">
              {shown.map((s) => <li key={s.id} className="rounded-xl border border-line p-3.5">
                <div className="flex items-start gap-3"><Media className="size-12 shrink-0 overflow-hidden rounded-lg bg-photo" src={s.logo} alt="" />
                  <div className="min-w-0 flex-1"><b className="block text-ink">{s.name}</b><small className="block text-xs text-muted">{s.city}, {s.state}{s.founding ? ' · Founding Maker' : ''}</small><small className="block break-all text-xs text-muted">{s.owner?.email}</small></div></div>
                <div className="mt-2.5 flex flex-wrap gap-1.5"><StatusPill status={s.status} label={SHOP_LABEL[s.status] || s.status} /><StatusPill status={s.verificationDetail?.status || 'not_started'} /><StatusPill status={s.payoutStatus || 'not_connected'} label={payoutStatusLabel(s.payoutStatus)} /></div>
                <button type="button" className="vbx-btn-outline mt-3 w-full" onClick={() => setOpenId(s.id)}>{canReview && s.status === 'pending' ? 'Review application' : 'View details'}<span className="sr-only"> for {s.name}</span></button>
              </li>)}
            </ul>
          </>}
        </Panel>
        {open && <SellerPanel shop={open} canReview={canReview} onClose={() => setOpenId(null)} onDone={(msg) => { setOpenId(null); announce(msg); res.reload() }}
          onStale={(msg) => { announce(msg); res.reload() }} />}
      </>
    }}</Async>
  </div>
}

function SellerPanel({ shop: s, canReview, onClose, onDone, onStale }: { shop: any; canReview: boolean; onClose: () => void; onDone: (msg: string) => void; onStale: (msg: string) => void }) {
  const [action, setAction] = useState<Action | null>(null)
  const [editImages, setEditImages] = useState(false)
  const v = s.verificationDetail || {}
  const verified = ['verified', 'submitted'].includes(v.status)
  // WP4: a booth launches with a tagline and an About the Maker story. Informational only, so existing shops are not blocked.
  const missing = missingBoothText(s.boothProfileMissing)
  const row = (label: string, value: ReactNode) => <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-3 py-2 text-sm"><dt className="text-muted">{label}</dt><dd className="m-0 break-words text-ink">{value || '—'}</dd></div>
  const actions: Action['kind'][] = !canReview ? [] : [
    ...(s.status !== 'approved' ? ['approved' as const] : []),
    ...(s.status === 'pending' ? ['rejected' as const] : []),
    ...(s.status === 'approved' ? ['suspended' as const, s.featured ? 'unfeature' as const : 'feature' as const] : []),
  ]
  return <SidePanel title={s.name} subtitle={`${s.city}, ${s.stateName || s.state} · joined ${formatDate(s.createdAt)}`} onClose={onClose}
    footer={actions.length ? <div className="flex flex-wrap gap-2">
      {actions.map((k) => <button key={k} type="button" onClick={() => setAction({ kind: k, shop: s })}
        className={k === 'approved' ? 'vbx-btn flex-1' : ACTION_COPY[k].danger ? 'vbx-btn-outline min-h-12 flex-1 text-danger hover:border-danger hover:text-danger' : 'vbx-btn-outline min-h-12 flex-1'}>
        {k === 'feature' || k === 'unfeature' ? <Star size={15} aria-hidden="true" /> : null}{s.status !== 'pending' && k === 'approved' ? 'Reinstate' : ACTION_COPY[k].verb}</button>)}
    </div> : <p className="m-0 text-xs text-muted">{canReview ? 'No actions available for this status.' : 'Your role can view sellers but not change them.'}</p>}>
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-1.5"><StatusPill status={s.status} label={SHOP_LABEL[s.status] || s.status} /><StatusPill status={v.status || 'not_started'} label={`Verification: ${statusLabel(v.status || 'not_started')}`} /></div>
      {s.statusReason && <p className="m-0 rounded-xl bg-canvas px-3.5 py-2.5 text-sm text-ink"><b>Reason on file:</b> {s.statusReason}</p>}
      {missing && <p data-booth-profile="incomplete" className="m-0 flex items-start gap-2 rounded-xl bg-warn-wash px-3.5 py-2.5 text-sm text-warn"><AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span><b>Booth profile incomplete.</b> Still needed: {missing}. Approving is still possible; the seller sees this on their launch checklist.</span></p>}
      <section aria-labelledby="sp-booth"><h3 id="sp-booth" className="m-0 font-sans text-xs font-bold uppercase tracking-[.08em] text-muted">Booth</h3>
        <dl className="m-0 mt-1 divide-y divide-line">
          {row('Booth address', s.status === 'approved' ? <a className="inline-flex min-h-6 items-center gap-1 font-semibold text-vb-link underline" href={href('/shop/' + s.slug)} target="_blank" rel="noopener">/shop/{s.slug} <ExternalLink size={13} aria-hidden="true" /></a> : `/shop/${s.slug} (not public)`)}
          {row('Makes', s.category)}
          {row('Tagline', s.tagline?.trim() ? s.tagline : <span className="text-warn">Not added yet</span>)}
          {row('About the Maker', s.story?.trim() ? <span className="line-clamp-6 whitespace-pre-line">{s.story}</span> : <span className="text-warn">Not added yet</span>)}
          {row('Founding Maker', s.founding ? 'Yes' : 'No')}
          {row('Featured on home', s.featured ? 'Yes' : 'No')}
          {row('Payouts', payoutStatusLabel(s.payoutStatus))}
        </dl>
      </section>
      <section aria-labelledby="sp-images"><div className="flex min-h-11 items-center justify-between gap-2"><h3 id="sp-images" className="m-0 font-sans text-xs font-bold uppercase tracking-[.08em] text-muted">Booth images</h3>
        {canReview && <button type="button" className="vbx-btn-outline min-h-10" onClick={() => setEditImages(true)}>Change images</button>}</div>
        <div className="mt-1 flex items-center gap-3">
          <Media className="size-14 shrink-0 overflow-hidden rounded-lg bg-photo" src={s.logo || null} alt={`${s.name} logo`} />
          <Media className="aspect-[3/1] min-w-0 flex-1 overflow-hidden rounded-lg bg-photo" src={s.cover || null} alt={`${s.name} cover`} />
        </div>
      </section>
      <section aria-labelledby="sp-owner"><h3 id="sp-owner" className="m-0 font-sans text-xs font-bold uppercase tracking-[.08em] text-muted">Account owner</h3>
        <dl className="m-0 mt-1 divide-y divide-line">{row('Name', s.owner?.fullName)}{row('Email', s.owner?.email)}</dl>
      </section>
      <section aria-labelledby="sp-verify"><h3 id="sp-verify" className="m-0 font-sans text-xs font-bold uppercase tracking-[.08em] text-muted">Verification details</h3>
        <dl className="m-0 mt-1 divide-y divide-line">
          {row('Status', statusLabel(v.status || 'not_started'))}
          {row('Sells as', v.businessType === 'business' ? 'Registered business' : v.businessType === 'individual' ? 'Individual / sole proprietor' : null)}
          {row('Legal name', v.legalName)}
          {v.businessType === 'business' && row('Business name', v.businessName)}
          {row('Phone', v.phone)}
          {row('Business city', v.city ? `${v.city}${v.state ? ', ' + v.state : ''}` : null)}
        </dl>
        <p className="m-0 mt-2 text-xs leading-relaxed text-muted">Collected for the INFORM Consumers Act. Street addresses aren’t shown here.</p>
      </section>
    </div>
    {editImages && <ShopImagesPanel shop={s} onClose={() => setEditImages(false)} onSaved={(msg) => { setEditImages(false); onDone(msg) }} />}
    {action && <ActionDialog action={action} verified={verified} onClose={() => setAction(null)} onDone={onDone}
      onStale={(msg) => { setAction(null); onStale(msg) }} />}
  </SidePanel>
}

function ActionDialog({ action, verified, onClose, onDone, onStale }: { action: Action; verified: boolean; onClose: () => void; onDone: (msg: string) => void; onStale: (msg: string) => void }) {
  const [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const copy = ACTION_COPY[action.kind], s = action.shop
  const errs = fieldErrors(error)
  const confirm = async () => {
    setBusy(true); setError(null)
    try {
      // Approval sends the digest of the verification this dialog was opened on; the API refuses (409) if it changed since.
      await api.admin.reviewSeller(s.id, action.kind === 'feature' || action.kind === 'unfeature' ? { featured: action.kind === 'feature' }
        : action.kind === 'approved' ? { status: action.kind, reason, verificationDigest: s.verificationDetail?.digest ?? null } : { status: action.kind, reason })
      onDone(`${s.name} ${copy.done}`)
    } catch (e: any) {
      if (e?.status === 409 && e?.code !== 'LOCATION_REQUIRED') return onStale('The seller’s details changed. Reload and review again.')
      setError(e); setBusy(false)
    }
  }
  const verb = s.status !== 'pending' && action.kind === 'approved' ? 'Reinstate' : copy.verb
  // Quick signup leaves city and state blank; the API refuses approval until they are set (409 LOCATION_REQUIRED).
  const noLocation = Array.isArray(s.boothProfileMissing) && s.boothProfileMissing.includes('location')
  return <ConfirmDialog title={`${verb} ${s.name}?`} onClose={onClose}
    actions={<><button type="button" className="vbx-btn-outline min-h-12" onClick={onClose} data-autofocus>Cancel</button>
      <button type="button" disabled={busy || (action.kind === 'approved' && noLocation && s.status !== 'approved')} onClick={confirm} className={copy.danger ? 'vbx-btn border-danger bg-danger hover:border-danger hover:bg-danger-fill' : 'vbx-btn'}>{busy ? 'Saving…' : verb}</button></>}>
    {action.kind === 'approved' && <p className="m-0">The booth and its published listings go live immediately{verified ? ', and submitted verification is marked verified' : ''}. The seller is emailed.</p>}
    {action.kind === 'approved' && noLocation && s.status !== 'approved' && <p data-location-required className="m-0 mt-2 flex items-start gap-2 rounded-lg bg-danger-wash px-3 py-2 text-danger"><AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />Approval needs the shop’s city and state, because buyers see them. Ask the seller to add them in Booth settings.</p>}
    {action.kind === 'approved' && missingBoothText(s.boothProfileMissing) && <p className="m-0 mt-2 flex items-start gap-2 rounded-lg bg-warn-wash px-3 py-2 text-warn"><AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />The booth profile still needs: {missingBoothText(s.boothProfileMissing)}.</p>}
    {action.kind === 'approved' && !verified && <p className="m-0 mt-2 flex items-start gap-2 rounded-lg bg-warn-wash px-3 py-2 text-warn"><AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />This seller hasn’t submitted verification details yet.</p>}
    {copy.needsReason && <>
      <p className="m-0">The seller sees this reason by email and in their dashboard.</p>
      <label htmlFor="action-reason" className="mt-3 block text-sm font-semibold text-ink">Reason (required)</label>
      <textarea id="action-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!errs.reason || undefined} aria-describedby={errs.reason ? 'action-reason-err' : undefined} className={inputClass.replace('h-12', 'min-h-24') + ' mt-1.5 resize-y py-3'} />
      {errs.reason && <small id="action-reason-err" role="alert" className="mt-1 block text-xs font-semibold text-danger">{errs.reason}</small>}
    </>}
    {(action.kind === 'feature' || action.kind === 'unfeature') && <p className="m-0">{action.kind === 'feature' ? 'The booth can appear in the Meet the Makers section of the home page.' : 'The booth stops appearing as a featured maker on the home page.'}</p>}
    {error && !errs.reason && <div className="mt-3"><FormAlert error={error} /></div>}
  </ConfirmDialog>
}
