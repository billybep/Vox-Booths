'use client'
// Marketplace Admin › Stripe check (GET /api/admin/stripe/status). Shows which Stripe account VoxBooths is connected to,
// whether it is in test mode and which features are ready. The API never returns a key; this page only displays.
import { CheckCircle2, XCircle } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Async } from '../components/ui'
import { PageHeader, Panel } from '../seller/ui'
import { RequirePermission } from './ui'

type Check = { key: string; label: string; ok: boolean; detail: string }
type Status = { mode: string; accountId: string | null; accountName: string | null; checkedWithStripe: boolean; ready: boolean; checks: Check[] }

export function AdminStripe() {
  return <RequirePermission perm="settings:manage" section="Stripe"><StripePage /></RequirePermission>
}

function StripePage() {
  const res = useResource<Status>(() => api.admin.stripeStatus(), [])
  return <div className="flex flex-col gap-5">
    <PageHeader title="Stripe" description="Check that VoxBooths uses the right Stripe account, in test mode, and which payment features are ready." />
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
  </div>
}
