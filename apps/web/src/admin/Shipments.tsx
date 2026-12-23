'use client'
// Marketplace Admin › Shipments. Reads GET /api/admin/shipments?status=&q= (orders:read; newest 200 by last change):
// Shippo labels with their tracking status, plus the webhook inbox backlog. Read-only: sellers buy and void labels in
// My Shop Dashboard; tracking updates arrive by webhook and the reconcile job (docs/SHIPPO_RUNBOOK.md).
import { useEffect, useState } from 'react'
import { AlertTriangle, ExternalLink } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Async } from '../components/ui'
import { formatCents, formatDate } from '../lib/format'
import { href } from '../lib/router'
import { PageHeader, Panel, StatusPill } from '../seller/ui'
import { RequirePermission, SearchField } from './ui'

const STATUS: [string, string, string][] = [
  ['', 'All', ''],
  ['label_purchased', 'Label created', 'pending'],
  ['in_transit', 'In transit', 'shipped'],
  ['delivered', 'Delivered', 'delivered'],
  ['failure', 'Delivery problem', 'failed'],
  ['returned', 'Returned', 'cancelled'],
  ['void_requested', 'Void pending', 'pending'],
  ['voided', 'Voided', 'voided'],
]
const pill = (s: string) => { const m = STATUS.find(([k]) => k === s); return <StatusPill status={m?.[2] || s} label={m?.[1] || s} /> }
const when = (v: string | null) => (v ? formatDate(v) : '—')

export function AdminShipments() {
  return <RequirePermission perm="orders:read" section="Shipments"><ShipmentsPage /></RequirePermission>
}

function ShipmentsPage() {
  const [status, setStatus] = useState('')
  const [input, setInput] = useState(''), [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(input.trim()), 350); return () => clearTimeout(t) }, [input])
  const res = useResource<any>(() => api.admin.shipments({ ...(status ? { status } : {}), ...(q ? { q } : {}) }), [status, q])

  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Shipments" description="Shipping labels bought through VoxBooths and where each package is. Sellers buy and void labels themselves; tracking updates arrive from the carrier." />
    <Async resource={res} skeleton="list">{(d) => {
      const list: any[] = d.shipments
      const stuck = d.inbox.failed + d.inbox.gaveUp
      return <>
        {!d.available && <p role="status" className="m-0 rounded-xl border border-line bg-canvas px-4 py-3 text-sm text-muted">Shipping labels are not switched on yet. This page fills in once the shipping database update is applied and Shippo is configured.</p>}
        {d.available && (d.inbox.pending > 0 || stuck > 0) && <p role="status" data-testid="shipments-inbox" className={'m-0 flex items-start gap-2 rounded-xl px-4 py-3 text-sm ' + (d.inbox.gaveUp ? 'bg-danger-wash text-danger' : 'bg-warn-wash text-warn')}>
          <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          <span>Carrier updates waiting: {d.inbox.pending} new{d.inbox.failed ? `, ${d.inbox.failed} retrying` : ''}{d.inbox.gaveUp ? `, ${d.inbox.gaveUp} gave up after 5 tries (the reconcile job still checks these labels)` : ''}.</span>
        </p>}
        <Panel>
          <div className="flex flex-col gap-3">
            <div role="group" aria-label="Filter shipments" className="scroll-row -mx-4 flex gap-2 px-4 md:mx-0 md:px-0">
              {STATUS.map(([k, l]) => <button key={k || 'all'} type="button" aria-pressed={status === k} onClick={() => setStatus(k)} className="vbx-chip shrink-0">{l}</button>)}
            </div>
            <SearchField label="Search shipments" value={input} onChange={setInput} placeholder="Tracking number or order number" className="md:max-w-md" />
          </div>
          <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{res.loading ? 'Loading…' : `${list.length} shipment${list.length === 1 ? '' : 's'}${list.length >= 200 ? ' (newest 200)' : ''}`}</p>
          {list.length === 0 ? <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">{q || status ? 'No shipments match this view.' : 'No labels bought yet.'}</p> : <>
            <div className="mt-2 hidden overflow-x-auto lg:block">
              <table className="w-full border-collapse text-left text-sm" data-testid="shipments-table">
                <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
                  <th className="py-2 pr-3 font-semibold">Order</th><th className="py-2 pr-3 font-semibold">Shop</th><th className="py-2 pr-3 font-semibold">Carrier</th>
                  <th className="py-2 pr-3 font-semibold">Tracking</th><th className="py-2 pr-3 font-semibold">Status</th><th className="py-2 pr-3 text-right font-semibold">Label</th><th className="py-2 font-semibold">Last checked</th>
                </tr></thead>
                <tbody>{list.map((s) => <tr key={s.id} className="border-b border-line align-top last:border-0">
                  <td className="py-2.5 pr-3"><a className="font-semibold text-vb-link no-underline hover:underline" href={href('/admin/orders')}>{s.orderId}</a><small className="block text-muted">{s.vendorOrderId}</small></td>
                  <td className="py-2.5 pr-3">{s.shop.name}</td>
                  <td className="py-2.5 pr-3">{s.carrier}<small className="block text-muted">{s.service}</small></td>
                  <td className="py-2.5 pr-3"><Tracking s={s} /></td>
                  <td className="py-2.5 pr-3">{pill(s.status)}{s.carrierStatus && <small className="mt-1 block text-muted">{s.carrierStatus}</small>}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">{formatCents(s.labelCostCents)}</td>
                  <td className="py-2.5">{when(s.lastCheckedAt)}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0 lg:hidden">{list.map((s) => <li key={s.id} className="rounded-xl border border-line p-3">
              <div className="flex items-start justify-between gap-2"><div><b className="block">{s.orderId}</b><small className="text-muted">{s.shop.name}</small></div>{pill(s.status)}</div>
              <p className="m-0 mt-2 text-sm text-ink-soft">{s.carrier} {s.service} · label {formatCents(s.labelCostCents)}</p>
              <div className="mt-1 text-sm"><Tracking s={s} /></div>
              <small className="mt-1 block text-muted">Last checked {when(s.lastCheckedAt)}</small>
            </li>)}</ul>
          </>}
        </Panel>
      </>
    }}</Async>
  </div>
}

function Tracking({ s }: { s: any }) {
  return s.trackingUrl
    ? <a className="inline-flex items-center gap-1 break-all text-vb-link no-underline hover:underline" href={s.trackingUrl} target="_blank" rel="noopener noreferrer">{s.trackingNumber}<ExternalLink size={13} aria-hidden="true" /><span className="sr-only"> (opens the carrier’s site)</span></a>
    : <span className="break-all">{s.trackingNumber}</span>
}
