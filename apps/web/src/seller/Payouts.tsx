'use client'
// My Shop Dashboard › Payouts. Reads GET /api/seller/payouts and starts Stripe Connect onboarding with
// POST /api/seller/payouts/onboarding, exactly as before. Statuses: not_connected → onboarding → active.
import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Circle, CreditCard, ExternalLink, Info, Lock } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Async, FormAlert, statusLabel } from '../components/ui'
import { formatCents } from '../lib/format'
import { useRoute } from '../lib/router'
import { PageHeader, Panel, StatusPill, paymentsEnabled, payoutStatusLabel } from './ui'
import { PAYOUT_SETUP_ERRORS, explainError } from '../lib/apiErrors'
import { MoneyPanels, hasMoney } from './Money'


const STATUS_COPY: Record<string, { label: string; tone: string; body: string }> = {
  not_connected: { label: 'Not connected', tone: 'not_connected', body: 'Connect a Stripe account so VoxBooths can send your earnings to your bank.' },
  onboarding: { label: 'Setup in progress', tone: 'pending', body: 'Stripe still needs some details before payouts can start. Continue where you left off.' },
  active: { label: 'Active', tone: 'active', body: 'Stripe has your details. Earnings from delivered or picked-up orders are paid to your bank by Stripe.' },
}

export function SellerPayouts() {
  const res = useResource<any>(() => api.seller.payouts(), [])
  const { params } = useRoute()
  const [busy, setBusy] = useState(false), [error, setError] = useState<any>(null)
  const connect = async () => {
    setBusy(true); setError(null)
    try { const { url } = await api.seller.startPayoutOnboarding(); if (url) window.location.href = url; else res.reload() } catch (e) { setError(explainError(e, PAYOUT_SETUP_ERRORS)) } finally { setBusy(false) }
  }
  return <div className="flex flex-col gap-5">
    <PageHeader title="Payouts" description="Buyers pay VoxBooths once at checkout. Your share of each order is paid to your bank through Stripe Connect. VoxBooths never sees your bank details." />
    {!paymentsEnabled && <div className="flex items-start gap-2.5 rounded-xl bg-warn-wash px-4 py-3 text-sm leading-relaxed text-warn" role="note">
      <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0" /><span><b>Payments aren’t enabled in this environment.</b> In local testing, setting up payouts records a test status only; elsewhere payout setup stays unavailable until payments are switched on. No Stripe account or bank is connected and no money moves.</span></div>}
    {params.get('return') === '1' && <div role="status" className="rounded-xl bg-vb-wash px-4 py-3 text-sm text-chip-ink">Welcome back from Stripe. It can take a few minutes for Stripe to confirm your details; refresh this page to see the latest status.</div>}
    {params.get('refresh') === '1' && <div role="status" className="rounded-xl bg-warn-wash px-4 py-3 text-sm text-warn">Your Stripe setup link expired. Choose “Continue setup” to get a new one.</div>}
    {error && <FormAlert error={error} />}
    <ChargebackNotice />
    <Async resource={res} skeleton="list">{(p) => <PayoutsView p={p} busy={busy} onConnect={connect} />}</Async>
  </div>
}

function PayoutsView({ p, busy, onConnect }: { p: any; busy: boolean; onConnect: () => void }) {
  const status: string = p.status in STATUS_COPY ? p.status : 'not_connected'
  const copy = STATUS_COPY[status]
  // In an environment without Stripe the API records 'active' without a real account: show no steps as done.
  const testOnly = status === 'active' && !paymentsEnabled
  const stepIndex = testOnly ? 0 : ({ not_connected: 0, onboarding: 1, active: 3 }[status] ?? 0)
  const steps = ['Create your Stripe account', 'Confirm your identity and bank with Stripe', 'Payouts turned on']
  const label = payoutStatusLabel(status)
  const body = testOnly ? 'This status was recorded without connecting Stripe, because payments aren’t enabled in this environment. No bank account is connected.' : copy.body
  const feePct = `${+(Number(p.feeRate) * 100).toFixed(2)}%`

  return <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:items-start lg:gap-6">
    <Panel title="Stripe Connect" action={<StatusPill status={copy.tone} label={label} />}>
      <p className="m-0 text-sm leading-relaxed text-muted">{body}</p>
      <ol className="m-0 mt-4 flex list-none flex-col gap-2 p-0">
        {steps.map((s, i) => { const done = i < stepIndex
          return <li key={s} className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-3 text-sm">
            {done ? <CheckCircle2 size={19} aria-hidden="true" className="shrink-0 text-success" /> : <Circle size={19} aria-hidden="true" className="shrink-0 text-outline" />}
            <span className={done ? 'text-muted' : 'font-semibold text-ink'}>{s}</span><span className="sr-only">{done ? ' (done)' : ' (to do)'}</span>
          </li> })}
      </ol>
      {status !== 'active' && <button type="button" className="vbx-btn mt-4 w-full" onClick={onConnect} disabled={busy}>
        {busy ? 'Opening Stripe…' : status === 'onboarding' ? <>Continue setup <ExternalLink size={16} aria-hidden="true" /></> : <>Set up payouts with Stripe <ExternalLink size={16} aria-hidden="true" /></>}
      </button>}
      <p className="m-0 mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted"><Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0" /> Stripe collects your tax ID and bank details on its own secure pages. You can update them with Stripe at any time.</p>
    </Panel>

    <div className="flex min-w-0 flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {[
          ['Delivered orders', formatCents(p.availableCents), 'Your earnings from delivered or picked-up orders'],
          ['In progress', formatCents(p.pendingCents), 'Orders not yet delivered or picked up'],
          ['Platform fee', feePct, 'Of the item price, per sale'],
        ].map(([k, v, d], i) => <div key={k} className={'rounded-2xl border border-line bg-surface p-4 ' + (i === 2 ? 'col-span-2 lg:col-span-1' : '')}>
          <span className="text-[13px] font-medium text-muted">{k}</span><strong className="mt-1.5 block text-[22px] font-bold tabular-nums text-ink">{v}</strong><small className="mt-0.5 block text-xs leading-snug text-muted">{d}</small>
        </div>)}
      </div>

      {hasMoney(p.money) && <MoneyPanels money={p.money} />}

      <Panel title="Earnings by order">
        {p.orders.length ? <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">Earnings for each paid order</caption>
              <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
                <th scope="col" className="py-2 pr-3 font-semibold">Order</th><th scope="col" className="py-2 pr-3 text-right font-semibold">Items</th><th scope="col" className="py-2 pr-3 text-right font-semibold">Shipping</th>
                <th scope="col" className="py-2 pr-3 text-right font-semibold">Fee</th><th scope="col" className="whitespace-nowrap py-2 pr-3 text-right font-semibold">You earn</th><th scope="col" className="py-2 font-semibold">Status</th>
              </tr></thead>
              <tbody>{p.orders.map((o: any) => <tr key={o.id} className="border-b border-line last:border-0">
                <td className="py-3 pr-3 font-semibold text-ink">{o.id}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{formatCents(o.subtotalCents)}</td><td className="py-3 pr-3 text-right tabular-nums">{formatCents(o.shippingCents)}</td>
                <td className="py-3 pr-3 text-right tabular-nums">−{formatCents(o.platformFeeCents)}</td><td className="py-3 pr-3 text-right font-semibold tabular-nums">{formatCents(o.payoutCents)}</td>
                <td className="py-3"><StatusPill status={o.status} label={statusLabel(o.status)} /></td>
              </tr>)}</tbody>
            </table>
          </div>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
            {p.orders.map((o: any) => <li key={o.id} className="rounded-xl border border-line p-3.5 text-sm">
              <div className="flex items-start justify-between gap-2"><b className="text-ink">{o.id}</b><StatusPill status={o.status} label={statusLabel(o.status)} /></div>
              <dl className="m-0 mt-2 grid grid-cols-[1fr_auto] gap-y-0.5 text-[13px]">
                <dt className="text-muted">Items</dt><dd className="m-0 text-right tabular-nums">{formatCents(o.subtotalCents)}</dd>
                <dt className="text-muted">Shipping</dt><dd className="m-0 text-right tabular-nums">{formatCents(o.shippingCents)}</dd>
                <dt className="text-muted">Platform fee</dt><dd className="m-0 text-right tabular-nums">−{formatCents(o.platformFeeCents)}</dd>
                <dt className="font-semibold text-ink">You earn</dt><dd className="m-0 text-right font-bold tabular-nums">{formatCents(o.payoutCents)}</dd>
              </dl>
            </li>)}
          </ul>
        </> : <div className="rounded-xl bg-canvas px-4 py-8 text-center">
          <CreditCard size={26} aria-hidden="true" className="mx-auto text-vb-blue-text" />
          <p className="m-0 mt-2 font-semibold text-ink">No earnings yet</p>
          <p className="m-0 mt-1 text-sm text-muted">Your first paid order will show here.</p>
        </div>}
        <p className="m-0 mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted"><Info size={14} aria-hidden="true" className="mt-0.5 shrink-0" /> Amounts come from paid orders. Refunds and transfer timing are handled by VoxBooths and Stripe and may change what you receive.</p>
      </Panel>
    </div>
  </div>
}

// Chargebacks on this shop's orders (GET /api/seller/disputes; empty before migration 0024). Amounts are API cents.
const DISPUTE_LABEL: Record<string, string> = { open: 'Under review', won: 'Won', lost: 'Lost', recovered: 'Recovered', written_off: 'Closed' }
function ChargebackNotice() {
  const res = useResource<any>(() => api.seller.disputes().catch(() => null), [])
  const d = res.data
  if (!d?.available || !d.disputes?.length) return null
  return <Panel title="Chargebacks">
    {d.payoutsHeld && <p role="status" data-testid="payouts-held" className="m-0 mb-3 flex items-start gap-2 rounded-xl bg-warn-wash px-4 py-3 text-sm text-warn">
      <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" /><span><b>Payouts are on hold.</b> A buyer's bank disputed a payment on one of your orders. New payouts resume once the dispute is settled. If it is lost, your share of the order is recovered from your payouts, as set out in the seller terms.</span></p>}
    <ul className="m-0 flex list-none flex-col gap-2 p-0">{d.disputes.map((x: any) => <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas px-3 py-2 text-sm">
      <span className="text-ink">Order {x.vendorOrderId} · {formatCents(x.amountCents)}</span>
      <StatusPill status={x.status === 'lost' ? 'failed' : x.status === 'open' ? 'pending' : 'delivered'} label={DISPUTE_LABEL[x.status] || x.status} />
    </li>)}</ul>
  </Panel>
}
