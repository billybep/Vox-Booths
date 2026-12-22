'use client'
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { BadgeCheck, CalendarDays, ClipboardCheck, Clock, CreditCard, DollarSign, ExternalLink, Gem, Flag, FolderKanban, Image as ImageIcon, LayoutDashboard, ListChecks, LogOut, Menu, MessageCircle, Package, Radio, ScrollText, ShieldCheck, SlidersHorizontal, Star, Store, Tags, Truck, UserRound, UserRoundCheck, Users, X } from 'lucide-react'
import { can, STAFF_ROLE_LABEL } from '@voxbazaar/shared'
import { useSession } from '../state/session'
import { href, navigate } from '../lib/router'
import { ThemeToggle } from '../components/ThemeToggle'

type NavItem = { label: string; url: string; icon: ComponentType<any>; perm?: string }
type NavGroup = { title: string; items: NavItem[] }

// Seller workspace, grouped the way sellers work: their shop, their sales, their settings.
const sellerNavigation: NavGroup[] = [
  { title: 'Shop', items: [
    { label: 'Overview', url: '/studio', icon: LayoutDashboard },
    { label: 'Your Booth', url: '/studio/booth', icon: Store },
    { label: 'Products', url: '/studio/products', icon: Package },
    { label: 'Bazaar Days', url: '/studio/bazaar-days', icon: CalendarDays },
    { label: 'Live booth', url: '/studio/live', icon: Radio },
  ] },
  { title: 'Sales', items: [
    { label: 'Orders', url: '/studio/orders', icon: ListChecks },
    { label: 'Messages', url: '/studio/messages', icon: MessageCircle },
    { label: 'Reviews', url: '/studio/reviews', icon: Star },
  ] },
  { title: 'Settings', items: [
    { label: 'Shipping', url: '/studio/shipping', icon: Truck },
    { label: 'Store hours', url: '/studio/store-hours', icon: Clock },
    { label: 'Plan', url: '/studio/plan', icon: Gem },
    { label: 'Payouts', url: '/studio/payouts', icon: CreditCard },
    { label: 'Verification', url: '/studio/verification', icon: BadgeCheck },
    { label: 'Account', url: '/studio/settings', icon: UserRound },
  ] },
]
export const adminNavigation: NavItem[] = [
  { label: 'Overview', url: '/admin', icon: LayoutDashboard, perm: 'stats:read' },
  { label: 'Sellers & verification', url: '/admin/sellers', icon: UserRoundCheck, perm: 'sellers:read' },
  { label: 'Orders & refunds', url: '/admin/orders', icon: ClipboardCheck, perm: 'orders:read' },
  { label: 'Shipments', url: '/admin/shipments', icon: Truck, perm: 'orders:read' },
  { label: 'Chargebacks', url: '/admin/disputes', icon: ShieldCheck, perm: 'orders:read' },
  { label: 'Listings', url: '/admin/products', icon: Package, perm: 'products:moderate' },
  { label: 'Reports & reviews', url: '/admin/reports', icon: Flag, perm: 'reports:manage' },
  { label: 'Users & staff', url: '/admin/users', icon: Users, perm: 'users:manage' },
  { label: 'Categories', url: '/admin/categories', icon: Tags, perm: 'categories:manage' },
  { label: 'Site images', url: '/admin/site-images', icon: ImageIcon, perm: 'settings:manage' },
  { label: 'Bazaar Days', url: '/admin/bazaar-days', icon: CalendarDays, perm: 'settings:manage' },
  { label: 'Finance', url: '/admin/finance', icon: DollarSign, perm: 'finance:read' },
  { label: 'Stripe', url: '/admin/stripe', icon: CreditCard, perm: 'settings:manage' },
  { label: 'Settings', url: '/admin/settings', icon: SlidersHorizontal, perm: 'settings:manage' },
  { label: 'Audit log', url: '/admin/audit', icon: ScrollText, perm: 'audit:read' },
]

// Admin sidebar groups; each item still needs its own permission, and empty groups are hidden.
const ADMIN_GROUPS: [string, string[]][] = [
  ['Marketplace', ['/admin', '/admin/bazaar-days']],
  ['Sellers & catalog', ['/admin/sellers', '/admin/products', '/admin/reports', '/admin/categories']],
  ['Content management', ['/admin/site-images']],
  ['Orders & money', ['/admin/orders', '/admin/shipments', '/admin/disputes', '/admin/finance']],
  ['Administration', ['/admin/users', '/admin/settings', '/admin/audit']],
]

function Sidebar({ name, groups, isActive, onNavigate, onClose }: { name: string; groups: NavGroup[]; isActive: (url: string) => boolean; onNavigate?: () => void; onClose?: () => void }) {
  const { user, logout } = useSession()
  const staff = user?.staffRole ? (STAFF_ROLE_LABEL as Record<string, string>)[user.staffRole] : null
  const link = (active: boolean) => 'flex min-h-11 items-center gap-3 rounded-lg px-3 text-[14px] no-underline ' + (active ? 'bg-vb-wash font-semibold text-chip-ink shadow-[inset_3px_0_0_var(--color-vb-blue)]' : 'font-medium text-ink-soft hover:bg-hover hover:text-ink')
  return <div className="flex h-full flex-col">
    <div className="flex items-center justify-between gap-2 px-5 pb-4 pt-5">
      <a href={href('/')} aria-label="VoxBooths marketplace home" className="flex items-center gap-2.5 no-underline">
        <picture className="shrink-0"><source srcSet="/images/voxbooths-mark-96.webp 96w, /images/voxbooths-mark.webp 256w" sizes="40px" type="image/webp" /><img src="/images/voxbooths-mark.png" alt="" width={256} height={256} className="block h-10 w-10" /></picture>
        <span><b className="block font-display text-[19px] leading-none tracking-[-.04em] text-[light-dark(#102448,#ECEEF2)]">VoxBooths</b><small className="mt-1 block text-[11px] font-semibold uppercase tracking-[.1em] text-muted">{name}</small></span>
      </a>
      {onClose && <button type="button" onClick={onClose} aria-label="Close navigation" className="btn-reset grid size-11 place-items-center rounded-lg hover:bg-hover"><X size={21} /></button>}
    </div>
    <div className="mx-4 mb-2 flex items-center gap-3 rounded-xl border border-line bg-canvas px-3 py-2.5">
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-vb-wash text-sm font-bold text-vb-link">{(user?.fullName || 'V')[0]}</span>
      <span className="min-w-0"><b className="block truncate text-[13px] text-ink">{user?.fullName}</b><small className="block truncate text-xs text-muted">{staff ? staff + ' · ' : ''}{user?.email}</small></span>
    </div>
    <nav aria-label={name + ' navigation'} className="flex-1 overflow-y-auto px-3 pb-4">
      {groups.map((g) => <div key={g.title} className="mt-4">
        <p className="m-0 mb-1 px-3 text-[11px] font-bold uppercase tracking-[.12em] text-muted">{g.title}</p>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {g.items.map(({ label, url, icon: Icon }) => <li key={url}><a href={href(url)} onClick={onNavigate} aria-current={isActive(url) ? 'page' : undefined} className={link(isActive(url))}><Icon size={18} aria-hidden="true" />{label}</a></li>)}
        </ul>
      </div>)}
    </nav>
    <div className="flex flex-col gap-0.5 border-t border-line px-3 py-3">
      <a href={href('/')} className={link(false)}><ExternalLink size={17} aria-hidden="true" /> View marketplace</a>
      <button type="button" className={'btn-reset w-full text-left ' + link(false)} onClick={async () => { if (await logout()) navigate('/') }}><LogOut size={17} aria-hidden="true" /> Sign out</button>
    </div>
  </div>
}

export function DashboardShell({ admin = false, pathname, children }: { admin?: boolean; pathname: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const { user } = useSession()
  const menuButton = useRef<HTMLButtonElement>(null)
  const drawer = useRef<HTMLDivElement>(null)
  const groups: NavGroup[] = admin
    ? ADMIN_GROUPS.map(([title, urls]) => ({ title, items: adminNavigation.filter((n) => urls.includes(n.url) && can(user, n.perm as any)) })).filter((g) => g.items.length)
    : sellerNavigation
  const name = admin ? 'Marketplace Admin' : 'My Shop Dashboard'
  const isActive = (url: string) => (url === '/studio' || url === '/admin' ? pathname === url : pathname.startsWith(url))
  const current = groups.flatMap((g) => g.items).find((n) => isActive(n.url))
  const close = () => { setOpen(false); menuButton.current?.focus() }

  useEffect(() => { setOpen(false) }, [pathname])
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    drawer.current?.querySelector<HTMLElement>('button, a')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key !== 'Tab' || !drawer.current) return
      const items = [...drawer.current.querySelectorAll<HTMLElement>('a[href], button')]
      const first = items[0], last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = prev; document.removeEventListener('keydown', onKey) }
  }, [open])

  // `vb-dash-shell` / `vb-dash-inner` keep the legacy styles the not-yet-redesigned dashboard pages rely on.
  return <div className="vb-dash-shell block lg:grid lg:grid-cols-[264px_minmax(0,1fr)]">
    <a className="vb-skip-link" href="#dash-main">Skip to main content</a>
    <aside className="sticky top-0 hidden h-screen border-r border-line bg-surface lg:block"><Sidebar name={name} groups={groups} isActive={isActive} /></aside>
    {open && <div className="fixed inset-0 z-50 lg:hidden">
      <button type="button" tabIndex={-1} aria-label="Close navigation" onClick={close} className="btn-reset absolute inset-0 bg-scrim" />
      <div ref={drawer} role="dialog" aria-modal="true" aria-label={name + ' navigation'} className="absolute inset-y-0 left-0 w-[min(300px,86vw)] bg-surface pb-[env(safe-area-inset-bottom)] shadow-[12px_0_32px_rgba(16,36,72,.18)]">
        <Sidebar name={name} groups={groups} isActive={isActive} onNavigate={() => setOpen(false)} onClose={close} />
      </div>
    </div>}
    <div className="min-w-0">
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-surface px-2 md:h-16 md:px-4 lg:px-8">
        <button ref={menuButton} type="button" onClick={() => setOpen(true)} aria-label="Open navigation" aria-expanded={open} aria-haspopup="dialog" className="btn-reset grid size-11 shrink-0 place-items-center rounded-lg hover:bg-hover lg:hidden"><Menu size={22} /></button>
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[15px] text-ink">{current?.label || name}</b>
          <small className="block truncate text-xs text-muted lg:hidden">{name}</small>
          <small className="hidden text-xs text-muted lg:block">{admin ? 'Run the marketplace' : 'Manage your booth, products and orders'}</small>
        </div>
        <ThemeToggle />
        <a href={href('/')} className="vbx-btn-outline min-h-10 shrink-0 px-3 max-sm:size-11 max-sm:px-0" aria-label="View marketplace"><Store size={17} aria-hidden="true" /><span className="max-sm:hidden">Marketplace</span></a>
      </header>
      <main id="dash-main" tabIndex={-1} className="vb-dash-main"><div className="vb-dash-inner">{children}</div></main>
    </div>
  </div>
}

export function DashTitle({ label, title, description, actions }: { label?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode }) { return <div className="vb-dash-title"><div>{label && <span className="vb-dash-overline">{label}</span>}<h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="vb-dash-actions">{actions}</div>}</div> }
export function DashCard({ title, extra, children, className = '' }: { title?: ReactNode; extra?: ReactNode; children?: ReactNode; className?: string }) { return <section className={'vb-dash-panel ' + className}>{(title || extra) && <div className="vb-dash-panel-heading"><h2>{title}</h2>{extra}</div>}{children}</section> }
export function DashBadge({ status, label }: { status?: string | null; label?: ReactNode }) { const norm = String(status || 'draft').toLowerCase().replace(/[\s_]+/g, '-'); return <span className={'vb-dash-badge is-' + norm}><span aria-hidden="true" className="vb-dash-status-dot" />{label || status}</span> }
export function DashStat({ label, value, detail, icon: Icon }: { label: ReactNode; value: ReactNode; detail?: ReactNode; icon?: ComponentType<any> }) { return <div className="vb-dash-stat"><div className="vb-dash-stat-top"><span>{label}</span>{Icon && <Icon size={18} />}</div><strong>{value}</strong>{detail && <small>{detail}</small>}</div> }
export function DashNotice({ children, tone }: { children: ReactNode; tone?: 'success' | 'danger' }) { return <div className={'vb-dash-notice' + (tone ? ' is-' + tone : '')}><ShieldCheck size={17} /><span>{children}</span></div> }
export function DashEmpty({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) { return <div className="vb-dash-empty"><FolderKanban size={29} /><h3>{title}</h3><p>{description}</p>{action}</div> }
export function ConfirmModal({ title, detail, confirmLabel = 'Confirm', danger = false, confirmDisabled = false, cancelDisabled = false, onConfirm, onClose, children }: { title: ReactNode; detail?: ReactNode; confirmLabel?: string; danger?: boolean; confirmDisabled?: boolean; cancelDisabled?: boolean; onConfirm: () => void; onClose: () => void; children?: ReactNode }) {
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }; document.addEventListener('keydown', esc); return () => document.removeEventListener('keydown', esc) }, [onClose])
  return <div className="vb-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
    <section className="vb-modal" role="alertdialog" aria-modal="true" aria-labelledby="vb-confirm-title"><h2 id="vb-confirm-title">{title}</h2>{detail && <p>{detail}</p>}{children}
      <div className="vb-modal-buttons"><button className="vb-outline-button" onClick={onClose} disabled={cancelDisabled} autoFocus>Cancel</button><button className={'vb-button ' + (danger ? 'vb-danger' : '')} onClick={onConfirm} disabled={confirmDisabled}>{confirmLabel}</button></div></section>
  </div>
}
