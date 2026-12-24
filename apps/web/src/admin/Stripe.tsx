'use client'
// Marketplace Admin › Stripe check (GET /api/admin/stripe/status). Shows which Stripe account VoxBooths is connected to,
// whether it is in test mode and which features are ready. The API never returns a key; this page only displays.
// Below it, seller payout setups that stopped and need a person (GET /api/admin/stripe/connect-reviews), with what Stripe
// said and a link to the request in Stripe's logs. A setup that Stripe refused can be cleared here
// (POST /api/admin/stripe/connect-reviews/:shopId/clear, migration 0026) so the seller can start again.
import { useState } from 'react'
import { AlertTriangle, CheckCircle2, ExternalLink, XCircle } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { PageHeader, Panel } from '../seller/ui'
import { ConfirmDialog, RequirePermission, useAnnounce } from './ui'
import { formatDate } from '../lib/format'

type Check = { key: string; label: string; ok: boolean; detail: string }
type Status = { mode: string; accountId: string | null; accountName: string | null; checkedWithStripe: boolean; ready: boolean; checks: Check[] }
type ProviderError = { type: string | null; code: string | null; param: string | null; message: string | null; requestId: string | null }
type Review = { shopId: string; shopName: string; shopSlug: string | null; state: string; reason: string; lastErrorCode: string | null
  providerHttpStatus: number | null; attempts: number; firstAttemptAt: string | null; updatedAt: string; accountId: string | null; providerError: ProviderError | null
  clearable?: boolean; clearBlocked?: string | null }
type Reviews = { available: boolean; errorDetails: boolean; clearAvailable?: boolean; reviews: Review[] }
const when = (iso: string | null) => (iso ? formatDate(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '')

export function AdminStripe() {
  return <RequirePermission perm="settings:manage" section="Stripe"><StripePage /></RequirePermission>
}

function StripePage() {
  const res = useResource<Status>(() => api.admin.stripeStatus(), [])
  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Stripe" description="Check that VoxBooths uses the right Stripe account, in test mode, and which payment features are ready." />
    <Async resource={res} skeleton="list" errorTitle="Stripe status couldn’t load">{(d) => <>
      <Panel title="Connected account">
        <p className="text-lg font-semibold text-ink">{d.accountName || (d.checkedWithStripe ? 'Unnamed account' : 'Not checked yet')}</p>
        <p className="text-sm text-muted">{d.accountId || 'No account id set'} · {d.mode === 'test' ? 'Test mode' : 'Not ready'}</p>
        <p className={`mt-2 text-sm font-semibold ${d.ready ? 'text-green-700' : 'text-red-700'}`} role="status">
          {d.ready ? 'Ready for test payments.' : d.checkedWithStripe ? 'Some checks need attention.' : 'Stripe was not contacted: finish the settings below first.'}</p>
      </Panel>
      <Panel title="Checks">
        <ul className="flex flex-col divide-y divide-line">
          {d.checks.map((c) => <li key={c.key} className="flex items-start gap-3 py-2">
            {c.ok ? <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-green-700" aria-label="OK" /> : <XCircle size={18} className="mt-0.5 shrink-0 text-red-700" aria-label="Needs attention" />}
            <div><p className="font-medium text-ink">{c.label}</p><p className="text-sm text-muted">{c.detail}</p></div>
          </li>)}
        </ul>
        <button type="button" className="vbx-btn-outline mt-3" onClick={res.reload} disabled={res.loading}>Check again</button>
      </Panel>
    </>}</Async>
    <ConnectReviews />
  </div>
}

function ConnectReviews() {
  const res = useResource<Reviews>(() => api.admin.stripeConnectReviews(), [])
  const [target, setTarget] = useState<Review | null>(null)
  const [notice, announce] = useAnnounce()
  return <Async resource={res} skeleton="list" errorTitle="Payout setups couldn’t load">{(d) => <Panel title="Payout setups needing review">
    {notice}
    {!d.available
      ? <p className="m-0 text-sm text-muted">Seller payout setup is not switched on in the database yet.</p>
      : d.reviews.length === 0
        ? <p className="m-0 text-sm text-muted" data-testid="connect-reviews-empty">No seller payout setup is waiting for review.</p>
        : <>
          <p className="m-0 text-sm text-muted">These sellers can’t continue payout setup until the cause is fixed and the stopped setup is cleared.</p>
          {!d.errorDetails && <p className="m-0 mt-2 text-sm text-muted">Stripe’s own message appears here after database update 0025.</p>}
          {!d.clearAvailable && d.reviews.some((r) => r.clearable) && <p className="m-0 mt-2 text-sm text-muted">Clearing a setup that Stripe refused is possible after database update 0026.</p>}
          <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">{d.reviews.map((r) => <ReviewCard key={r.shopId} r={r} onClear={d.clearAvailable && r.clearable ? () => setTarget(r) : undefined} />)}</ul>
        </>}
    <button type="button" className="vbx-btn-outline mt-3" onClick={res.reload} disabled={res.loading}>Refresh</button>
    {target && <ClearDialog review={target} onClose={() => setTarget(null)} onDone={(msg) => { setTarget(null); announce(msg); res.reload() }} />}
  </Panel>}</Async>
}

function ClearDialog({ review: r, onClose, onDone }: { review: Review; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const confirm = async () => {
    setBusy(true); setError(null)
    try {
      await api.admin.clearStripeConnectReview(r.shopId, { reason: reason.trim() || undefined })
      onDone(`Payout setup cleared for ${r.shopName}. The seller can start again from My Shop Dashboard › Payouts.`)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const errs = fieldErrors(error)
  return <ConfirmDialog title="Clear this payout setup?" onClose={onClose}
    actions={<><button type="button" className="vbx-btn-outline min-h-12" onClick={onClose} data-autofocus>Cancel</button>
      <button type="button" className="vbx-btn min-h-12" disabled={busy} onClick={confirm}>{busy ? 'Checking Stripe…' : 'Clear setup'}</button></>}>
    <p className="m-0">Stripe refused the request for <b className="text-ink"><bdi>{r.shopName}</bdi></b>{r.providerHttpStatus ? ` (HTTP ${r.providerHttpStatus})` : ''}, so no Stripe account was created.</p>
    <p className="m-0 mt-2">VoxBooths checks Stripe’s connected accounts first. The refused request is kept on record, and the seller can then start payout setup again. Fix the cause first, or Stripe will refuse it again.</p>
    <label htmlFor="clear-reason" className="mt-3 block text-sm font-semibold text-ink">Reason (optional)</label>
    <textarea id="clear-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} placeholder="What was fixed"
      className="mt-1.5 w-full rounded-xl border border-outline bg-surface px-3.5 py-2.5 text-[16px] text-ink md:text-[15px]" />
    {error && <div className="mt-3"><FormAlert error={errs.reason ? { message: errs.reason } : error} /></div>}
  </ConfirmDialog>
}

function ReviewCard({ r, onClear }: { r: Review; onClear?: () => void }) {
  const e = r.providerError
  return <li className="rounded-2xl border border-line bg-surface p-4" data-testid="connect-review">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="m-0 font-semibold text-ink"><bdi>{r.shopName}</bdi></p>
        <p className="m-0 text-sm text-muted">{r.shopId}{r.accountId ? ` · ${r.accountId}` : ''}</p>
      </div>
      <p className="m-0 text-sm text-muted">{r.attempts} attempt{r.attempts === 1 ? '' : 's'} · last {when(r.updatedAt)}</p>
    </div>
    <p className="m-0 mt-2 flex items-start gap-2 text-sm font-medium text-ink">
      <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-red-700" />
      <span>{r.reason}{r.providerHttpStatus ? ` (HTTP ${r.providerHttpStatus})` : ''}</span>
    </p>
    {e?.message && <blockquote className="m-0 mt-2 break-words rounded-xl bg-canvas px-3 py-2 text-sm text-ink" data-testid="stripe-message">
      <span className="font-semibold">Stripe said: </span>{e.message}
    </blockquote>}
    {(e?.code || e?.param) && <p className="m-0 mt-2 break-words text-xs text-muted">{e.code && <>Code <code>{e.code}</code></>}{e.code && e.param ? ' · ' : ''}{e.param && <>Field <code>{e.param}</code></>}</p>}
    {e?.requestId && <p className="m-0 mt-2 flex flex-wrap items-center gap-x-2 text-sm">
      <span className="text-muted">Request <code>{e.requestId}</code></span>
      <a className="inline-flex items-center gap-1 font-semibold text-vb-blue-text underline" href={`https://dashboard.stripe.com/test/logs/${encodeURIComponent(e.requestId)}`} target="_blank" rel="noopener noreferrer">
        Open in Stripe logs<ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>
    </p>}
    {onClear && <button type="button" className="vbx-btn-outline mt-3" onClick={onClear}>Clear failed setup<span className="sr-only"> for {r.shopName}</span></button>}
  </li>
}
