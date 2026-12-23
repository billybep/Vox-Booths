'use client'
// Marketplace Admin › Overview. Numbers come from GET /api/admin/stats; the seller and listing breakdowns
// are counted from GET /api/admin/sellers and /api/admin/products, loaded only for roles allowed to read them.
import type { ComponentType, ReactNode } from 'react'
import { SalesInsights } from '../components/SalesInsights'
import { ArrowRight, ChevronRight, ClipboardCheck, DollarSign, Flag, Package, Store, UserRoundCheck, Users } from 'lucide-react'
import { can, STAFF_ROLE_LABEL } from '@voxbazaar/shared'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Async, ErrorState, Skeleton } from '../components/ui'
import { useSession } from '../state/session'
import { formatCents, formatDate } from '../lib/format'
import { href } from '../lib/router'
import { PageHeader, Panel, StatusPill } from '../seller/ui'

const skip = () => Promise.resolve(null)

function Stat({ label, value, detail, icon: Icon, to }: { label: string; value: ReactNode; detail: ReactNode; icon: ComponentType<any>; to?: string | null }) {
  const body = <><div className="flex items-center justify-between gap-2 text-[13px] font-medium text-muted"><span>{label}</span><Icon size={17} aria-hidden="true" className="text-vb-blue-text" /></div>
    <strong className="mt-2 block text-[22px] font-bold tabular-nums tracking-[-.01em] text-ink md:text-[26px]">{value}</strong><small className="mt-0.5 block text-xs text-muted">{detail}</small></>
  return to ? <a href={href(to)} className="block rounded-2xl border border-line bg-surface p-4 no-underline hover:border-vb-blue md:p-5">{body}</a> : <div className="rounded-2xl border border-line bg-surface p-4 md:p-5">{body}</div>
}

/** Horizontal breakdown bar with a legend; counts only, no estimates. */
function Breakdown({ parts, label }: { parts: { key: string; label: string; n: number; color: string; to?: string }[]; label: string }) {
  const total = parts.reduce((a, p) => a + p.n, 0)
  return <div>
    <div className="flex h-2.5 overflow-hidden rounded-full bg-track" role="img" aria-label={`${label}: ${parts.map((p) => `${p.n} ${p.label}`).join(', ')}`}>
      {total > 0 && parts.filter((p) => p.n).map((p) => <span key={p.key} style={{ width: `${(p.n / total) * 100}%`, background: p.color }} />)}
    </div>
    <ul className="m-0 mt-3 grid list-none grid-cols-2 gap-x-4 gap-y-1 p-0 text-sm">
      {parts.map((p) => <li key={p.key}>{p.to ? <a href={href(p.to)} className="flex min-h-9 items-center gap-2 no-underline hover:text-vb-link hover:underline">
        <span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: p.color }} /><span className="flex-1 text-ink-soft">{p.label}</span><b className="tabular-nums text-ink">{p.n}</b></a>
        : <span className="flex min-h-9 items-center gap-2"><span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: p.color }} /><span className="flex-1 text-ink-soft">{p.label}</span><b className="tabular-nums text-ink">{p.n}</b></span>}</li>)}
    </ul>
  </div>
}

export function AdminOverview() {
  const { user } = useSession()
  const perms = { sellers: can(user, 'sellers:read'), products: can(user, 'products:moderate'), orders: can(user, 'orders:read'), reports: can(user, 'reports:manage'), finance: can(user, 'finance:read') }
  const stats = useResource<any>(() => api.admin.stats(), [])
  const sellers = useResource<any[] | null>(() => (perms.sellers ? api.admin.sellers({}) : skip()), [perms.sellers])
  const listings = useResource<any[] | null>(() => (perms.products ? api.admin.products({}) : skip()), [perms.products])
  const role = user?.staffRole ? (STAFF_ROLE_LABEL as Record<string, string>)[user.staffRole] : 'Staff'

  return <div className="flex flex-col gap-5 md:gap-6">
    <Async resource={stats} skeleton="list">{(s) => {
      const queue = [
        perms.sellers && { n: s.pendingSellers, icon: UserRoundCheck, text: `${s.pendingSellers} seller ${s.pendingSellers === 1 ? 'application' : 'applications'} awaiting review`, sub: 'Check verification details, then approve or reject', to: '/admin/sellers?status=pending' },
        perms.reports && { n: s.openReports, icon: Flag, text: `${s.openReports} open ${s.openReports === 1 ? 'report' : 'reports'}`, sub: 'Listings and shops flagged by buyers', to: '/admin/reports' },
      ].filter(Boolean) as { n: number; icon: ComponentType<any>; text: string; sub: string; to: string }[]
      const open = queue.filter((q) => q.n > 0)
      return <>
        <PageHeader overline="Marketplace Admin" title="Marketplace overview" description={`Signed in as ${role}. ${s.buyers ?? 0} buyer ${s.buyers === 1 ? 'account' : 'accounts'} on VoxBooths. You see the sections your role can manage.`} />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <Stat label="Active sellers" value={s.sellers} detail={`${s.pendingSellers} awaiting review`} icon={Store} to={perms.sellers ? '/admin/sellers' : null} />
          <Stat label="Live listings" value={s.products} detail="Published, in approved shops" icon={Package} to={perms.products ? '/admin/products' : null} />
          <Stat label="Paid orders" value={s.orders} detail={`GMV ${formatCents(s.gmvCents)} (items only)`} icon={ClipboardCheck} to={perms.orders ? '/admin/orders' : null} />
          <Stat label="Platform fees" value={formatCents(s.feesCents)} detail="Excludes cancelled or refunded orders" icon={DollarSign} to={perms.finance ? '/admin/finance' : null} />
        </div>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:gap-6">
          <div className="flex min-w-0 flex-col gap-5 lg:gap-6">
            {s.insights && <Panel title="Sales insights"><SalesInsights data={s.insights} /></Panel>}
            <Panel title="Needs attention">
              {open.length ? <ul className="m-0 flex list-none flex-col p-0">
                {open.map((q) => <li key={q.to}><a href={href(q.to)} className="flex min-h-14 items-center gap-3 border-b border-line text-sm no-underline last:border-0 hover:text-vb-link">
                  <q.icon size={18} aria-hidden="true" className="shrink-0 text-warn" /><span className="min-w-0 flex-1"><b className="block text-ink">{q.text}</b><small className="text-xs text-muted">{q.sub}</small></span><ChevronRight size={16} aria-hidden="true" />
                </a></li>)}
              </ul> : <p className="m-0 text-sm text-muted">Nothing waiting in your queues.</p>}
            </Panel>

            {perms.orders && <Panel title="Recent orders" action={<a href={href('/admin/orders')} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-vb-link no-underline hover:underline">All orders <ArrowRight size={15} aria-hidden="true" /></a>}>
              {s.recentOrders.length ? <ul className="m-0 flex list-none flex-col p-0">
                {/* Buyer contact details stay on the Orders page; the overview only needs the order itself. */}
                {s.recentOrders.map((o: any) => <li key={o.id} className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line py-2 text-sm last:border-0">
                  <span className="min-w-0"><b className="block text-ink">{o.id}</b><small className="text-xs text-muted">{formatDate(o.createdAt)} · {o.vendorOrders.length} {o.vendorOrders.length === 1 ? 'shop' : 'shops'}</small></span>
                  <span className="flex flex-wrap items-center gap-2">{o.vendorOrders.slice(0, 2).map((v: any) => <StatusPill key={v.id} status={v.status} />)}<b className="tabular-nums">{formatCents(o.totalCents)}</b></span>
                </li>)}
              </ul> : <p className="m-0 text-sm text-muted">No orders yet. They appear here as soon as buyers check out.</p>}
            </Panel>}
          </div>

          <div className="flex min-w-0 flex-col gap-5 lg:gap-6">
            {perms.sellers && <Panel title="Sellers & verification" action={<a href={href('/admin/sellers')} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-vb-link no-underline hover:underline">Manage <ArrowRight size={15} aria-hidden="true" /></a>}>
              {sellers.error ? <ErrorState error={sellers.error} onRetry={sellers.reload} /> : !sellers.data ? <Skeleton variant="list" count={3} plain /> : <div className="grid gap-5">
                <Breakdown label="Shops by status" parts={[
                  { key: 'approved', label: 'Approved', n: sellers.data.filter((x) => x.status === 'approved').length, color: '#0F7A4A', to: '/admin/sellers?status=approved' },
                  { key: 'pending', label: 'Awaiting review', n: sellers.data.filter((x) => x.status === 'pending').length, color: '#C98A12', to: '/admin/sellers?status=pending' },
                  { key: 'suspended', label: 'Suspended', n: sellers.data.filter((x) => x.status === 'suspended').length, color: '#B42335', to: '/admin/sellers?status=suspended' },
                  { key: 'rejected', label: 'Rejected', n: sellers.data.filter((x) => x.status === 'rejected').length, color: '#8497AA', to: '/admin/sellers?status=rejected' },
                ]} />
                <div><p className="m-0 mb-2 text-xs font-bold uppercase tracking-[.08em] text-muted">Verification</p>
                  <Breakdown label="Seller verification" parts={[
                    { key: 'verified', label: 'Verified', n: sellers.data.filter((x) => x.verificationDetail?.status === 'verified').length, color: '#0F7A4A' },
                    { key: 'submitted', label: 'Submitted', n: sellers.data.filter((x) => x.verificationDetail?.status === 'submitted').length, color: '#1B63E0' },
                    { key: 'missing', label: 'Not started', n: sellers.data.filter((x) => !x.verificationDetail?.status || x.verificationDetail.status === 'not_started').length, color: '#C98A12' },
                  ]} /></div>
              </div>}
            </Panel>}

            {perms.products && <Panel title="Catalog & moderation" action={<a href={href('/admin/products')} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-vb-link no-underline hover:underline">Review <ArrowRight size={15} aria-hidden="true" /></a>}>
              {listings.error ? <ErrorState error={listings.error} onRetry={listings.reload} /> : !listings.data ? <Skeleton variant="list" count={3} plain /> :
                <Breakdown label="Listings by status" parts={[
                  { key: 'published', label: 'Published', n: listings.data.filter((x) => x.status === 'published').length, color: '#0F7A4A', to: '/admin/products?status=published' },
                  { key: 'removed', label: 'Removed', n: listings.data.filter((x) => x.status === 'removed').length, color: '#B42335', to: '/admin/products?status=removed' },
                  { key: 'draft', label: 'Drafts', n: listings.data.filter((x) => x.status === 'draft').length, color: '#8497AA', to: '/admin/products?status=draft' },
                ]} />}
              {listings.data && listings.data.length >= 500 && <p className="m-0 mt-2 text-xs text-muted">Counts cover the 500 most recently updated listings.</p>}
            </Panel>}

            <Panel title="Sections">
              <div className="grid grid-cols-2 gap-2">
                {[[UserRoundCheck, 'Sellers', '/admin/sellers', perms.sellers], [Package, 'Listings', '/admin/products', perms.products], [Flag, 'Reports', '/admin/reports', perms.reports], [ClipboardCheck, 'Orders', '/admin/orders', perms.orders], [Users, 'Users', '/admin/users', can(user, 'users:manage')], [DollarSign, 'Finance', '/admin/finance', perms.finance]]
                  .filter(([, , , ok]) => ok).map(([Icon, label, to]: any) => <a key={to} href={href(to)} className="flex min-h-12 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-ink no-underline hover:border-vb-blue hover:text-vb-link"><Icon size={17} aria-hidden="true" className="shrink-0 text-vb-blue-text" />{label}</a>)}
              </div>
            </Panel>
          </div>
        </div>
      </>
    }}</Async>
  </div>
}
