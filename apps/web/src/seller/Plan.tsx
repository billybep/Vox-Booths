'use client'
// My Shop Dashboard › Plan. Starter Booth (free) or Premium Booth ($19.99/month through Stripe Billing, migration 0023).
// The API owns price, status and Stripe; this page only displays and redirects to Stripe Checkout or the billing portal.
// When Stripe is not configured the API reports available: false and the upgrade is switched off.
import { useEffect, useState } from 'react'
import { Check, Gem } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { PageHeader, Panel } from './ui'

type Sub = { available: boolean; plan: 'starter' | 'premium' | null; chosen: boolean; status: string; priceCents: number; interval: string
  currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; canManage: boolean }

const money = (c: number) => `$${(c / 100).toFixed(2)}`
const ACTIVE = ['trialing', 'active', 'past_due']

export function SellerPlan() {
  const res = useResource<Sub>(() => api.seller.subscription(), [])
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get('checkout')
    if (c === 'success') setNotice('Thanks! Your Premium Booth is being set up. It can take a minute to show here.')
    else if (c === 'cancelled') setNotice('Checkout was cancelled. You were not charged.')
  }, [])
  return <div className="flex flex-col gap-5">
    <PageHeader title="Plan" description="Choose how your booth runs on VoxBooths." />
    {notice && <div className="vb-form-success" role="status">{notice}</div>}
    <Async resource={res} skeleton="list" errorTitle="Your plan couldn’t load">{(d) => <Plans sub={d} reload={res.reload} />}</Async>
  </div>
}

function Plans({ sub, reload }: { sub: Sub; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<any>(null)
  const [done, setDone] = useState<string | null>(null)
  const premium = sub.plan === 'premium' && ACTIVE.includes(sub.status)
  const run = async (key: string, fn: () => Promise<any>) => {
    setBusy(key); setError(null); setDone(null)
    try {
      const r = await fn()
      if (r?.url) { window.location.assign(r.url); return }
      setDone('You’re on the Starter Booth.'); reload()
    } catch (e) { setError(e) } finally { setBusy(null) }
  }
  return <div className="flex flex-col gap-4">
    <FormAlert error={error} success={done} />
    <div className="grid gap-4 md:grid-cols-2">
      <Panel title="Starter Booth">
        <p className="text-2xl font-semibold text-ink">Free</p>
        <ul className="my-3 flex flex-col gap-1 text-sm text-muted">
          <li className="flex gap-2"><Check size={16} aria-hidden /> Your booth and products on VoxBooths</li>
          <li className="flex gap-2"><Check size={16} aria-hidden /> Standard marketplace fees</li>
        </ul>
        {premium ? <p className="text-sm text-muted">Included with Premium.</p>
          : sub.chosen && sub.plan === 'starter' ? <p className="text-sm font-semibold text-ink">Your current plan</p>
          : <button type="button" className="vbx-btn-outline" disabled={!!busy} onClick={() => run('starter', () => api.seller.chooseStarter())}>Stay on Starter</button>}
      </Panel>
      <Panel title="Premium Booth">
        <p className="text-2xl font-semibold text-ink">{money(sub.priceCents)}<span className="text-sm font-normal text-muted"> / month</span></p>
        <ul className="my-3 flex flex-col gap-1 text-sm text-muted">
          <li className="flex gap-2"><Gem size={16} aria-hidden /> Everything in Starter</li>
          <li className="flex gap-2"><Gem size={16} aria-hidden /> Billed monthly by Stripe; cancel anytime</li>
        </ul>
        {premium ? <div className="flex flex-col gap-2 text-sm">
            <p className="font-semibold text-ink">Your current plan{sub.status === 'past_due' ? ' (payment past due)' : ''}</p>
            {sub.currentPeriodEnd && <p className="text-muted">{sub.cancelAtPeriodEnd ? 'Ends' : 'Renews'} on {new Date(sub.currentPeriodEnd).toLocaleDateString('en-US', { dateStyle: 'medium' })}</p>}
          </div>
          : sub.available ? <button type="button" className="vbx-btn" disabled={!!busy} onClick={() => run('checkout', () => api.seller.subscriptionCheckout())}>{busy === 'checkout' ? 'Opening Stripe…' : 'Upgrade to Premium'}</button>
          : <p className="text-sm text-muted">Premium Booth isn’t available right now. Your booth keeps working on Starter.</p>}
        {sub.canManage && <button type="button" className="vbx-btn-outline mt-3" disabled={!!busy} onClick={() => run('portal', () => api.seller.subscriptionPortal())}>Manage billing</button>}
      </Panel>
    </div>
  </div>
}
