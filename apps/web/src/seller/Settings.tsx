'use client'
// My Shop Dashboard › Account. Only what the API supports today: account details are read-only
// (there is no profile-update endpoint), password changes go through the Forgot password page (an emailed link; it says when reset is unavailable).
import { BadgeCheck, ChevronRight, CreditCard, KeyRound, LogOut, Store, Truck } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Async } from '../components/ui'
import { useSession } from '../state/session'
import { boothAddress, useSiteOrigin } from '../lib/origin'
import { href, navigate } from '../lib/router'
import { PageHeader, Panel, StatusPill, payoutStatusLabel } from './ui'

const SHOP_STATUS: Record<string, string> = { approved: 'Live', pending: 'Under review', rejected: 'Not approved', suspended: 'Suspended' }

export function SellerSettings() {
  const { user, logout } = useSession()
  const res = useResource<any>(() => api.seller.dashboard(), [])
  const origin = useSiteOrigin() // the live origin, like Your Booth and Open Your Shop (lib/origin.ts)
  const row = 'flex min-h-14 items-center gap-3 border-b border-line text-sm no-underline last:border-0 hover:text-vb-link'
  return <div className="flex flex-col gap-5">
    <PageHeader title="Account" description="Your sign-in details and where to manage each part of your shop." />
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
      <div className="flex min-w-0 flex-col gap-5">
        <Panel title="Sign-in details">
          <dl className="m-0 grid gap-3 text-sm">
            <div><dt className="font-semibold text-ink">Name</dt><dd className="m-0 text-muted">{user?.fullName}</dd></div>
            <div><dt className="font-semibold text-ink">Email</dt><dd className="m-0 break-all text-muted">{user?.email}</dd></div>
          </dl>
          <p className="m-0 mt-3 text-xs leading-relaxed text-muted">Changing your name or email isn’t available in the dashboard yet.</p>
        </Panel>
        <Panel title="Password">
          <p className="m-0 text-sm leading-relaxed text-muted">To change your password, we’ll email a secure link to {user?.email || 'your address'}. The link expires in 1 hour.</p>
          <a href={href('/forgot-password')} className="vbx-btn-outline mt-4 inline-flex min-h-12 items-center gap-2 no-underline"><KeyRound size={16} aria-hidden="true" /> Change password</a>
        </Panel>
        <Panel title="Sign out">
          <p className="m-0 text-sm text-muted">Sign out of VoxBooths on this device.</p>
          <button type="button" className="vbx-btn-outline mt-4 min-h-12" onClick={async () => { await logout(); navigate('/') }}><LogOut size={16} aria-hidden="true" /> Sign out</button>
        </Panel>
      </div>

      <Async resource={res} skeleton="list">{(d) => <Panel title="Your shop">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas px-3.5 py-3">
          <span className="min-w-0"><b className="block text-sm text-ink">{d.shop.name}</b><small className="block break-all text-xs text-muted">{boothAddress(origin, d.shop.slug)}</small></span>
          <StatusPill status={d.shop.status} label={SHOP_STATUS[d.shop.status] || d.shop.status} />
        </div>
        <ul className="m-0 flex list-none flex-col p-0">
          {[
            [Store, 'Your Booth', 'Name, branding, story and policies', '/studio/booth', null],
            [Truck, 'Shipping & pickup', 'Rates, processing time, local pickup', '/studio/shipping', null],
            [CreditCard, 'Payouts', 'Stripe Connect and earnings', '/studio/payouts', d.payouts?.status, payoutStatusLabel(d.payouts?.status)],
            [BadgeCheck, 'Verification', 'Seller identity (INFORM Consumers Act)', '/studio/verification', d.verification?.status],
          ].map(([Icon, title, sub, to, st, stLabel]: any) => <li key={to}><a href={href(to)} className={row}>
            <Icon size={18} aria-hidden="true" className="shrink-0 text-vb-blue-text" />
            <span className="min-w-0 flex-1"><b className="block text-ink">{title}</b><small className="block text-xs text-muted">{sub}</small></span>
            {st && <StatusPill status={st} label={stLabel} />}<ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
          </a></li>)}
        </ul>
      </Panel>}</Async>
    </div>
  </div>
}
