'use client'
// Marketplace Admin › Chargebacks. Reads GET /api/admin/disputes?status= (orders:read) and resolves a lost dispute with
// PATCH /api/admin/disputes/:id (orders:refund). Amounts come from the API in integer cents; nothing is calculated here.
// Recovery itself (reversing the seller's transfer) is done in the Stripe Dashboard for now, then recorded here.
import { useState } from 'react'
import { AlertTriangle, ShieldAlert } from 'lucide-react'
import { can } from '@voxbazaar/shared'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { useSession } from '../state/session'
import { formatCents, formatDate } from '../lib/format'
import { href } from '../lib/router'
import { Field, PageHeader, Panel, StatusPill, inputClass } from '../seller/ui'
import { RequirePermission } from './ui'

const STATUS: [string, string, string][] = [
  ['', 'All', ''],
  ['open', 'Open', 'pending'],
  ['lost', 'Lost, to recover', 'failed'],
  ['won', 'Won', 'delivered'],
  ['recovered', 'Recovered', 'active'],
  ['written_off', 'Written off', 'cancelled'],
]
const pill = (s: string) => { const m = STATUS.find(([k]) => k === s); return <StatusPill status={m?.[2] || s} label={m?.[1] || s} /> }
const REASON: Record<string, string> = { fraudulent: 'Fraud', product_not_received: 'Not received', product_unacceptable: 'Not as described', duplicate: 'Duplicate', subscription_canceled: 'Canceled', unrecognized: 'Unrecognized', credit_not_processed: 'Credit not processed', general: 'General' }

export function AdminDisputes() {
  return <RequirePermission perm="orders:read" section="Chargebacks"><DisputesPage /></RequirePermission>
}

function DisputesPage() {
  const { user } = useSession()
  const canResolve = can(user, 'orders:refund')
  const [status, setStatus] = useState('')
  const res = useResource<any>(() => api.admin.disputes(status ? { status } : {}), [status])
  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Chargebacks" description="When a buyer's bank reverses a payment, Stripe takes it from the VoxBooths balance. Each shop's share is recorded here and that shop's payouts are held until the dispute is won, or the amount is recovered from the seller." />
    <Async resource={res} skeleton="list">{(d) => {
      const list: any[] = d.disputes
      return <>
        {!d.available && <p role="status" className="m-0 rounded-xl border border-line bg-canvas px-4 py-3 text-sm text-muted">Chargeback records are not switched on yet. This page fills in once the database update (0024) is applied.</p>}
        {d.available && d.totals.lost > 0 && <p role="status" data-testid="disputes-to-recover" className="m-0 flex items-start gap-2 rounded-xl bg-danger-wash px-4 py-3 text-sm text-danger">
          <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          <span><b>{formatCents(d.totals.toRecoverCents)}</b> to recover from sellers on {d.totals.lost} lost chargeback{d.totals.lost === 1 ? '' : 's'}. Reverse the seller's transfer in the Stripe Dashboard, then mark it recovered here.</span>
        </p>}
        <Panel>
          <div role="group" aria-label="Filter chargebacks" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
            {STATUS.map(([k, l]) => <button key={k || 'all'} type="button" aria-pressed={status === k} onClick={() => setStatus(k)} className="vbx-chip shrink-0">{l}</button>)}
          </div>
          <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{res.loading ? 'Loading…' : `${list.length} chargeback${list.length === 1 ? '' : 's'}${d.available ? `, ${d.totals.open} open` : ''}`}</p>
          {list.length === 0
            ? <p className="m-0 mt-3 flex flex-col items-center gap-2 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted"><ShieldAlert size={20} aria-hidden="true" />{status ? 'No chargebacks in this view.' : 'No chargebacks. They appear here when Stripe reports one.'}</p>
            : <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">{list.map((x) => <DisputeCard key={x.id} d={x} canResolve={canResolve} onSaved={(u) => res.setData((cur: any) => ({ ...cur, disputes: cur.disputes.map((y: any) => (y.id === u.id ? { ...y, ...u } : y)) }))} />)}</ul>}
        </Panel>
      </>
    }}</Async>
  </div>
}

function DisputeCard({ d, canResolve, onSaved }: { d: any; canResolve: boolean; onSaved: (u: any) => void }) {
  const [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const save = async (status: 'recovered' | 'written_off') => {
    setBusy(true); setError(null)
    try { onSaved(await api.admin.resolveDispute(d.id, { status, note })) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const errs = fieldErrors(error)
  return <li className="rounded-2xl border border-line bg-surface p-4" data-testid="dispute-card">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <b className="block text-ink">{d.shop?.name || 'Shop'}</b>
        <small className="text-xs text-muted">Order <a className="text-vb-blue underline" href={href('/admin/orders')}>{d.orderId}</a> · {formatDate(d.createdAt)} · {REASON[d.reason] || d.reason || 'No reason given'}</small>
      </div>
      {pill(d.status)}
    </div>
    <dl className="m-0 mt-3 grid grid-cols-3 gap-2 text-sm">
      <div><dt className="text-xs text-muted">Shop's share</dt><dd className="m-0 font-semibold tabular-nums text-ink">{formatCents(d.amountCents)}</dd></div>
      <div><dt className="text-xs text-muted">Already paid to seller</dt><dd className="m-0 font-semibold tabular-nums text-ink">{formatCents(d.transferredCents)}</dd></div>
      <div><dt className="text-xs text-muted">To recover</dt><dd className="m-0 font-semibold tabular-nums text-ink">{formatCents(d.recoveryCents)}</dd></div>
    </dl>
    {d.note && <p className="m-0 mt-2 text-sm text-muted">Note: {d.note}{d.resolvedBy ? ` (${d.resolvedBy})` : ''}</p>}
    {d.status === 'lost' && canResolve && <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
      {error && !errs.note && <FormAlert error={error} />}
      <Field label="Note" hint="Say how it was recovered, or why it is written off." error={errs.note}>{({ id, describedBy, invalid }) =>
        <input id={id} aria-describedby={describedBy} aria-invalid={invalid} className={inputClass} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="vbx-btn" disabled={busy} onClick={() => save('recovered')}>{busy ? 'Saving…' : 'Mark recovered'}</button>
        <button type="button" className="vbx-btn-outline min-h-12" disabled={busy} onClick={() => save('written_off')}>Write off</button>
      </div>
    </div>}
  </li>
}
