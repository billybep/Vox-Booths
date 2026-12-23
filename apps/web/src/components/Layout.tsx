'use client'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, ChevronDown, Heart, History, Home, LayoutGrid, LogOut, Menu, Radio, Search, ShoppingBag, UserRound, X } from 'lucide-react'
import { api } from '../api'
import { browseEntries, browseHref } from '../lib/browse'
import { useResource } from '../lib/useResource'
import { useCart } from '../state/cart'
import { useSaved } from '../state/saved'
import { useSession, type SessionUser } from '../state/session'
import { href, navigate } from '../lib/router'
import { ThemeToggle } from './ThemeToggle'
import { formatCents } from '../lib/format'
import { useT, type MessageKey } from '../i18n'
import { LanguageMenu, LanguageOptions } from './LanguageSwitcher'
import { useBump } from '../motion/useBump'
import { addRecentSearch, clearRecentSearches, readRecentSearches } from '../lib/recentSearches'

interface Category { slug: string; name: string }

// /bazaar-days is the public Bazaar Day calendar.
// Switch LIVE_PATH to the Live page when it lands.
export const BAZAAR_DAYS_PATH = '/bazaar-days'
export const LIVE_PATH = '/#open-now'

// Official UI terms (PDF §8 / brief §4): Shop All, Bazaar Days, Meet the Makers, Shop Local Makers.
// `label` is the translation key (src/i18n); `name` stays for code that matches on the English term.
export const navLinks: { name: string; label: MessageKey; path: string }[] = [
  { name: 'Shop All', label: 'nav.shopAll', path: '/products' },
  { name: 'Bazaar Days', label: 'nav.bazaarDays', path: BAZAAR_DAYS_PATH },
  { name: 'Meet the Makers', label: 'nav.meetMakers', path: '/makers' },
  { name: 'Shop Local Makers', label: 'nav.shopLocal', path: '/local' },
]

/** Seller and staff get their workspace; everyone else is invited to open a shop. */
const workspaceLink = (user: SessionUser | null): { label: MessageKey; path: string } =>
  user?.role === 'seller' ? { label: 'nav.myShop', path: '/studio' } : user?.role === 'admin' ? { label: 'nav.marketplaceAdmin', path: '/admin' } : { label: 'nav.openShop', path: '/sell' }

const isCurrent = (pathname: string, path: string) => (path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(path + '/'))

/** The site logo uploaded in Marketplace Admin › Site images (null: the built-in logo). Set by StoreChrome. */
export type SiteLogo = { src: string; alt: string; width: number; height: number }
export const SiteLogoContext = createContext<SiteLogo | null>(null)

// The built-in VoxBooths by Voxlumedia logo (generated from public/images/voxbooths-logo.png by scripts/generate-pwa-icons.mjs).
// An uploaded logo replaces it. Its wordmark is dark navy, so on a dark background pass onDark: only the "V" mark is shown
// until a white version exists. In the dark theme the header shows voxbooths-logo-header-dark (wordmark recoloured light).
// The header logo is 148-224 px wide (176 px from 1280 px when compact): 1x screens get the 240 px file, 2x the 480 px one.
// voxbooths-logo-header-dark-240.webp is the dark wordmark scaled down; there is no generator for the dark version.
const logoSizes = (compactFromXl: boolean) => (compactFromXl ? '(min-width: 1280px) 176px, ' : '') + '(min-width: 768px) 224px, (min-width: 375px) 176px, 148px'

export function Brand({ onDark = false, compactFromXl = false, className = '' }: { onDark?: boolean; compactFromXl?: boolean; className?: string } = {}) {
  const custom = useContext(SiteLogoContext)
  const homeLabel = useT()('brand.home')
  if (onDark) return <a className={'vb-brand min-h-11 ' + className} href={href('/')} aria-label={homeLabel}><picture><source srcSet="/images/voxbooths-mark-96.webp 96w, /images/voxbooths-mark.webp 256w" sizes="44px" type="image/webp" /><img src="/images/voxbooths-mark.png" alt="VoxBooths by Voxlumedia" width={256} height={256} className="block h-11 w-11" /></picture></a>
  // An uploaded logo of any shape fits the built-in logo's box: as wide as it at most, and no taller.
  if (custom) return <a className={'vb-brand min-h-11 ' + className} href={href('/')} aria-label={homeLabel}><img src={custom.src} alt={custom.alt} width={custom.width} height={custom.height} fetchPriority="high" className={'block h-auto w-auto max-h-[30px] max-w-[148px] min-[375px]:max-h-[36px] min-[375px]:max-w-[176px] md:max-h-[46px] md:max-w-[224px]' + (compactFromXl ? ' xl:max-h-[36px] xl:max-w-[176px]' : '')} /></a>
  return <a className={'vb-brand min-h-11 ' + className} href={href('/')} aria-label={homeLabel}><picture className="theme-light"><source srcSet="/images/voxbooths-logo-header-240.webp 240w, /images/voxbooths-logo-header.webp 480w" sizes={logoSizes(compactFromXl)} type="image/webp" /><img src="/images/voxbooths-logo-header.png" alt="VoxBooths by Voxlumedia" width={480} height={120} fetchPriority="high" className={'block h-auto w-[148px] min-[375px]:w-[176px] md:w-[224px]' + (compactFromXl ? ' xl:w-[176px]' : '')} /></picture><picture className="theme-dark"><source srcSet="/images/voxbooths-logo-header-dark-240.webp 240w, /images/voxbooths-logo-header-dark.webp 480w" sizes={logoSizes(compactFromXl)} type="image/webp" /><img src="/images/voxbooths-logo-header-dark.png" alt="VoxBooths by Voxlumedia" width={480} height={120} loading="lazy" className={'block h-auto w-[148px] min-[375px]:w-[176px] md:w-[224px]' + (compactFromXl ? ' xl:w-[176px]' : '')} /></picture></a>
}

function CountBadge({ value, pop = 0 }: { value: number; pop?: number }) {
  if (!value) return null
  // `pop` changes when the count goes up: the new key replays the pop animation (see .vb-pop in globals.css).
  return <span key={pop} className={(pop ? 'vb-pop ' : '') + 'absolute -end-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-vb-blue px-1 text-[10px] font-bold leading-none text-white'}>{value > 99 ? '99+' : value}</span>
}

type Suggestions = { query: string; products: { slug: string; title: string; image: string; fromPriceCents: number; shopName: string }[]; shops: { slug: string; name: string; city: string; state: string }[]; categories: { slug: string; name: string }[] }

/** Type-ahead for the header search: after 2 letters, a few products, makers and categories (GET /api/search/suggest). */
function useSuggestions(value: string) {
  const [data, setData] = useState<Suggestions | null>(null)
  useEffect(() => {
    const q = value.trim()
    if (q.length < 2) { setData(null); return }
    let alive = true
    const t = setTimeout(() => { api.catalog.suggest(q).then((d: Suggestions) => { if (alive) setData(d) }).catch(() => { if (alive) setData(null) }) }, 200)
    return () => { alive = false; clearTimeout(t) }
  }, [value])
  return data
}

function SearchForm({ id, value, onChange, onSubmit, categories = [], className = '' }: { id: string; value: string; onChange: (v: string) => void; onSubmit: (e: FormEvent) => void; categories?: Category[]; className?: string }) {
  const [open, setOpen] = useState(false), t = useT()
  // Before two letters are typed: the visitor's recent searches (this browser) and the categories as shortcuts.
  const [recent, setRecent] = useState<string[]>([]), input = useRef<HTMLInputElement>(null)
  const opened = () => { setRecent(readRecentSearches()); setOpen(true) }
  const starting = open && value.trim().length < 2 && (recent.length > 0 || categories.length > 0)
  const data = useSuggestions(open ? value : '')
  const links = data ? [
    ...data.products.map((p) => ({ key: 'p' + p.slug, path: '/product/' + p.slug, label: p.title, hint: `${p.shopName} · ${formatCents(p.fromPriceCents)}`, image: p.image })),
    ...data.shops.map((sh) => ({ key: 's' + sh.slug, path: '/shop/' + sh.slug, label: sh.name, hint: `${t('search.maker')}${sh.city ? ` · ${sh.city}, ${sh.state}` : ''}`, image: '' })),
    ...data.categories.map((c) => ({ key: 'c' + c.slug, path: '/products?category=' + encodeURIComponent(c.slug), label: c.name, hint: t('search.category'), image: '' })),
  ] : []
  const shown = open && links.length > 0
  return <div className={'relative ' + className} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false) }}
    onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
    <form role="search" onSubmit={(e) => { setOpen(false); onSubmit(e) }} className="flex h-11 w-full min-w-0 flex-1 items-center gap-2 rounded-full border border-outline bg-surface ps-4 pe-1 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue">
      <label className="vb-sr-only" htmlFor={id}>{t('search.label')}</label>
      <Search size={18} aria-hidden="true" className="shrink-0 text-muted" />
      <input ref={input} id={id} value={value} onChange={(e) => { onChange(e.target.value); setOpen(true) }} onFocus={opened} onClick={() => { if (!open) opened() }} type="search" enterKeyHint="search" autoComplete="off"
        aria-autocomplete="list" aria-controls={id + (starting ? '-start' : '-suggest')} aria-expanded={shown || starting}
        placeholder={t('search.placeholder')} className="h-full min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-[light-dark(#5B6B80,#8790A0)] md:text-sm" />
      <button type="submit" aria-label={t('search.submit')} className="btn-reset grid size-9 shrink-0 place-items-center rounded-full text-ink hover:bg-cream"><ArrowRight size={18} className="rtl:-scale-x-100" /></button>
    </form>
    {starting && <div id={id + '-start'} className="absolute inset-x-0 top-[calc(100%+6px)] z-40 max-h-[70vh] overflow-y-auto rounded-2xl border border-line bg-surface p-3 shadow-[0_12px_32px_rgba(11,26,48,.16)] md:min-w-[320px]" data-search-start>
      {recent.length > 0 && <div className="mb-3">
        <div className="mb-1 flex items-center justify-between gap-2 ps-1">
          <p className="m-0 text-xs font-bold uppercase tracking-[.08em] text-muted">{t('search.recent')}</p>
          <button type="button" onClick={() => { clearRecentSearches(); setRecent([]); input.current?.focus() }} className="btn-reset min-h-9 px-1.5 text-xs font-semibold text-vb-link hover:underline">{t('search.clearRecent')}</button>
        </div>
        <ul aria-label={t('search.recent')} className="m-0 list-none p-0">{recent.map((q) => <li key={q}>
          <a href={href('/products?q=' + encodeURIComponent(q))} onClick={() => { addRecentSearch(q); onChange(q); setOpen(false) }} className="flex min-h-11 items-center gap-3 rounded-xl px-2 text-sm text-ink no-underline hover:bg-cream focus:bg-cream">
            <History size={16} aria-hidden="true" className="shrink-0 text-muted" /><span className="truncate" dir="auto">{q}</span>
          </a></li>)}</ul>
      </div>}
      {categories.length > 0 && <div>
        <p className="m-0 mb-2 ps-1 text-xs font-bold uppercase tracking-[.08em] text-muted">{t('search.browse')}</p>
        <ul aria-label={t('search.browse')} className="m-0 flex list-none flex-wrap gap-1.5 p-0">{browseEntries(categories).map((e) => <li key={e.key}>
          <a href={href(browseHref(e))} onClick={() => setOpen(false)} className="inline-flex min-h-9 items-center rounded-full border border-outline px-3 text-[13px] font-semibold text-ink no-underline hover:border-ink focus:border-ink">{e.name}</a>
        </li>)}</ul>
      </div>}
    </div>}
    {shown && <ul id={id + '-suggest'} aria-label={t('search.suggestions')} className="absolute inset-x-0 top-[calc(100%+6px)] z-40 m-0 max-h-[70vh] list-none overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-[0_12px_32px_rgba(11,26,48,.16)] md:min-w-[320px]">
      {links.map((l) => <li key={l.key}><a href={href(l.path)} onClick={() => setOpen(false)} className="flex min-h-11 items-center gap-3 rounded-xl px-2.5 py-1.5 text-ink no-underline hover:bg-cream focus:bg-cream">
        {l.image ? <img src={l.image} alt="" className="size-9 shrink-0 rounded-lg object-cover" /> : <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-cream"><Search size={15} /></span>}
        <span className="min-w-0"><span className="block truncate text-sm font-semibold">{l.label}</span><span className="block truncate text-xs text-muted">{l.hint}</span></span>
      </a></li>)}
      <li><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={(e) => { setOpen(false); onSubmit(e as unknown as FormEvent) }} className="btn-reset flex min-h-11 w-full items-center gap-2 rounded-xl px-2.5 text-sm font-semibold text-vb-link hover:bg-cream">{t('search.seeAll', { q: value.trim() })} <ArrowRight size={15} aria-hidden="true" className="rtl:-scale-x-100" /></button></li>
    </ul>}
  </div>
}

function AccountMenu() {
  const { user, logout } = useSession(), t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [])
  if (!user) return <a className="flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-1 text-sm font-semibold text-ink no-underline hover:text-vb-link" href={href('/login')}><UserRound size={19} /><span>{t('account.signIn')}</span></a>
  const item = 'flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-ink no-underline hover:bg-hover hover:text-vb-link'
  const ws = workspaceLink(user)
  return <div className="relative" ref={ref}>
    <button type="button" className="btn-reset flex min-h-11 items-center gap-1.5 px-1 text-sm font-semibold text-ink hover:text-vb-link" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)}>
      <UserRound size={19} /><span className="max-w-28 truncate whitespace-nowrap">{user.fullName.split(' ')[0]}</span><ChevronDown size={15} aria-hidden="true" />
    </button>
    {open && <div role="menu" className="absolute end-0 top-[calc(100%+8px)] z-40 flex min-w-56 flex-col rounded-2xl border border-line bg-surface p-1.5 shadow-[0_14px_34px_rgba(16,36,72,.12)]">
      <a role="menuitem" className={item} href={href('/account')} onClick={() => setOpen(false)}>{t('account.myOrders')}</a>
      <a role="menuitem" className={item} href={href('/account/messages')} onClick={() => setOpen(false)}>{t('account.messages')}</a>
      <a role="menuitem" className={item} href={href('/account/saved')} onClick={() => setOpen(false)}>{t('account.saved')}</a>
      <a role="menuitem" className={item} href={href('/account/following')} onClick={() => setOpen(false)}>{t('account.following')}</a>
      {user.role !== 'buyer' && <a role="menuitem" className={item} href={href(ws.path)} onClick={() => setOpen(false)}>{t(user.role === 'seller' ? 'nav.myShopDashboard' : 'nav.marketplaceAdmin')}</a>}
      <button role="menuitem" type="button" className={'btn-reset mt-1 border-t border-line ' + item} onClick={async () => { setOpen(false); if (await logout()) navigate('/') }}><LogOut size={16} /> {t('account.signOut')}</button>
    </div>}
  </div>
}

/** Off-canvas menu for phones and tablets (below 1024px). Holds the full nav, the categories and Sign out. */
function MenuSheet({ open, onClose, categories, returnFocus }: { open: boolean; onClose: () => void; categories: Category[]; returnFocus: () => void }) {
  const { user, logout } = useSession(), t = useT()
  const panel = useRef<HTMLDivElement>(null)
  // Open/close animation: `mounted` keeps the sheet in the page while it slides out,
  // `shown` drives the slide/fade classes. Reduced motion closes instantly.
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (open) {
      setMounted(true)
      let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setShown(true)) })
      return () => cancelAnimationFrame(frame)
    }
    setShown(false)
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => setMounted(false), reduce ? 0 : 200)
    return () => window.clearTimeout(timer)
  }, [open])
  useEffect(() => {
    if (!open) return
    // Lock page scroll without a layout shift: pad the body by the scrollbar width it loses.
    const { overflow, paddingRight } = document.body.style
    const gap = window.innerWidth - document.documentElement.clientWidth
    document.body.style.overflow = 'hidden'
    if (gap > 0) document.body.style.paddingRight = gap + 'px'
    panel.current?.querySelector<HTMLElement>('button, a')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); returnFocus() }
      if (e.key !== 'Tab' || !panel.current) return
      const items = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')]
      const first = items[0], last = items[items.length - 1]
      if (!panel.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); return }
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = overflow; document.body.style.paddingRight = paddingRight; document.removeEventListener('keydown', onKey) }
  }, [open, onClose, returnFocus])
  if (!open && !mounted) return null
  const ws = workspaceLink(user)
  const close = () => { onClose(); returnFocus() }
  const link = 'flex min-h-12 items-center rounded-lg px-3 text-[15px] font-medium text-ink no-underline hover:bg-cream hover:text-navy'
  const heading = 'px-3 pb-1 pt-4 text-[12px] font-bold uppercase tracking-[.12em] text-muted'
  const motion = 'duration-(--vb-duration-base) ease-vb motion-reduce:transition-none '
  return <div className={'fixed inset-0 z-50 lg:hidden' + (open ? '' : ' pointer-events-none')} aria-hidden={open ? undefined : true}>
    <button type="button" aria-label={t('header.closeMenu')} tabIndex={-1} className={'btn-reset absolute inset-0 bg-scrim transition-opacity ' + motion + (shown ? 'opacity-100' : 'opacity-0')} onClick={close} />
    <div ref={panel} role="dialog" aria-modal="true" aria-label={t('header.menu')}
      className={'absolute inset-y-0 start-0 flex w-[min(360px,88vw)] flex-col overflow-y-auto overscroll-contain bg-surface pb-[env(safe-area-inset-bottom)] shadow-[12px_0_32px_rgba(11,26,48,.18)] rtl:shadow-[-12px_0_32px_rgba(11,26,48,.18)] transition-transform ' + motion + (shown ? 'translate-x-0' : '-translate-x-full rtl:translate-x-full')}>
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-line-warm px-4">
        <span className="text-sm font-semibold text-muted">{user ? t('header.hi', { name: user.fullName.split(' ')[0] }) : t('header.welcome')}</span>
        <span className="flex items-center gap-1"><ThemeToggle />
        <button type="button" aria-label={t('header.closeMenu')} className="btn-reset grid size-11 place-items-center rounded-lg text-ink hover:bg-cream" onClick={close}><X size={22} /></button></span>
      </div>
      <nav aria-label={t('header.menu')} className="flex flex-col px-2 pb-6">
        <LanguageOptions className="px-1 pt-4" />
        {!user && <div className="grid grid-cols-2 gap-2 px-1 pt-4">
          <a className="inline-flex min-h-11 items-center justify-center rounded-full bg-fill px-4 text-sm font-semibold text-on-fill no-underline" href={href('/login')}>{t('account.signIn')}</a>
          <a className="inline-flex min-h-11 items-center justify-center rounded-full border border-outline px-4 text-sm font-semibold text-ink no-underline" href={href('/register')}>{t('account.createAccount')}</a>
        </div>}
        <p className={heading}>{t('nav.discoverShop')}</p>
        {navLinks.map((l) => <a key={l.path} className={link} href={href(l.path)}>{t(l.label)}</a>)}
        <p className={heading}>{t('nav.byCategory')}</p>
        {browseEntries(categories).map((e) => <a key={e.key} className={link} href={href(browseHref(e))}>{e.name}</a>)}
        <p className={heading}>{t('account.yours')}</p>
        <a className={link} href={href(user ? '/account' : '/login?next=/account')}>{t('account.myOrders')}</a>
        <a className={link} href={href(user ? '/account/messages' : '/login?next=/account/messages')}>{t('account.messages')}</a>
        <a className={link} href={href('/account/saved')}>{t('account.saved')}</a>
        <a className={link} href={href(user ? '/account/following' : '/login?next=/account/following')}>{t('account.following')}</a>
        <p className={heading}>{t('menu.sell')}</p>
        <a className={link} href={href(ws.path)}>{t(user?.role === 'seller' ? 'nav.myShopDashboard' : ws.label)}</a>
        <p className={heading}>{t('menu.help')}</p>
        <a className={link} href={href('/help/buyer-promise')}>{t('help.buyerPromise')}</a>
        <a className={link} href={href('/help/shipping-returns')}>{t('help.shippingReturns')}</a>
        {user && <button type="button" className={'btn-reset mt-4 w-full border-t border-line-warm pt-2 text-start ' + link} onClick={async () => { onClose(); if (await logout()) navigate('/') }}><LogOut size={17} className="me-2 rtl:-scale-x-100" /> {t('account.signOut')}</button>}
      </nav>
    </div>
  </div>
}

export function Header({ pathname, params }: { pathname: string; params: URLSearchParams }) {
  const [menu, setMenu] = useState(false)
  const [phoneSearch, setPhoneSearch] = useState(false)
  const { count, ready: bagReady } = useCart()
  const bagBump = useBump(count, bagReady)
  const saved = useSaved()
  const { user } = useSession(), t = useT()
  const categories = useResource<Category[]>(() => api.catalog.categories(), [])
  const [search, setSearch] = useState('')
  const menuButton = useRef<HTMLButtonElement>(null)
  const q = params.get('q') || ''
  useEffect(() => { setSearch(q) }, [q])
  useEffect(() => { setMenu(false); setPhoneSearch(false) }, [pathname])
  useEffect(() => { if (phoneSearch) document.getElementById('header-search-phone')?.focus() }, [phoneSearch])

  const submit = (e: FormEvent) => { e.preventDefault(); addRecentSearch(search); navigate('/products?q=' + encodeURIComponent(search.trim())) }
  const closeMenu = useCallback(() => setMenu(false), [])
  const focusMenuButton = useCallback(() => menuButton.current?.focus(), [])
  const ws = workspaceLink(user)
  const cats = categories.data || []
  const iconLink = 'relative inline-flex size-11 shrink-0 items-center justify-center rounded-full text-ink no-underline hover:bg-cream hover:text-navy'
  const navLink = (active: boolean) => 'flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 text-[14px] font-semibold no-underline ' + (active ? 'border-navy text-navy' : 'border-transparent text-ink-2 hover:text-navy')
  const catLink = (active: boolean) => 'flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-0.5 text-[13.5px] font-medium no-underline ' + (active ? 'border-vb-blue text-vb-link' : 'border-transparent text-ink-2 hover:text-vb-link')
  const catActive = (slug: string) => pathname === '/products' && params.get('category') === slug
  const primary = navLinks.map((l) => {
    const active = l.path === '/products' ? pathname === '/products' && !params.get('category') && !params.get('tags') : !l.path.includes('#') && isCurrent(pathname, l.path)
    return <a key={l.path} className={navLink(active)} href={href(l.path)} aria-current={active ? 'page' : undefined}>{t(l.label)}</a>
  })

  return <>
    <header className="sticky top-0 z-30 border-b border-line-warm bg-surface [view-transition-name:vb-header]">
      <div className="vb-shell flex h-[60px] items-center gap-1 md:h-[68px] md:gap-4 lg:gap-6">
        <button ref={menuButton} type="button" className="btn-reset -ms-2 grid size-11 shrink-0 place-items-center rounded-full text-ink hover:bg-cream lg:hidden" onClick={() => setMenu(true)} aria-label={t('header.openMenu')} aria-expanded={menu} aria-haspopup="dialog"><Menu size={23} /></button>
        {/* In Arabic the logo's mark faces the search box; its artwork reaches a little past the image box. */}
        <Brand compactFromXl className="rtl:me-4" />
        <nav aria-label={t('nav.main')} className="hidden shrink-0 items-center gap-5 xl:flex">{primary}</nav>
        {/* The search box takes only the space left over (a size container), so it can never cover the main nav:
            when less than 8.5rem is left (long labels, a long account button) it becomes the search icon instead. */}
        <div className="@container flex min-w-0 flex-1 items-center justify-end">
          <SearchForm id="header-search" value={search} onChange={setSearch} onSubmit={submit} categories={categories.data || []} className="hidden w-full max-w-[320px] md:@min-[8.5rem]:flex xl:max-w-[260px]" />
          <button type="button" className={'btn-reset ' + iconLink + ' md:@min-[8.5rem]:hidden'} aria-label={t('header.openSearch')} aria-expanded={phoneSearch} aria-controls="phone-search" onClick={() => setPhoneSearch((v) => !v)}><Search size={20} /></button>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 lg:gap-1.5">
          <LanguageMenu className="max-md:hidden" />
          <ThemeToggle className="max-md:hidden" />
          <a className={iconLink + ' max-md:hidden'} href={href('/account/saved')} aria-label={t('header.saved', { count: saved.ids.length })}><Heart size={20} /><CountBadge value={saved.ids.length} /></a>
          <a className={iconLink} href={href('/cart')} aria-label={count === 1 ? t('header.bagOne') : t('header.bag', { count })}><span key={bagBump} className={bagBump ? 'vb-bump inline-flex' : 'inline-flex'}><ShoppingBag size={20} /></span><CountBadge value={count} pop={bagBump} /></a>
          <div className="hidden lg:block"><AccountMenu /></div>
          <a className="hidden min-h-11 shrink-0 items-center rounded-full bg-fill px-5 text-[13.5px] font-semibold whitespace-nowrap text-on-fill no-underline hover:bg-fill-hover lg:inline-flex" href={href(ws.path)}>{t(ws.label)}</a>
        </div>
      </div>
      {phoneSearch && <div id="phone-search" className="vb-shell pb-2.5"><SearchForm id="header-search-phone" value={search} onChange={setSearch} onSubmit={submit} categories={categories.data || []} /></div>}
      {/* Below 1280px the main nav sits in this second row, before the categories; from 1280px it is in the top row. */}
      <nav aria-label={t('nav.byCategory')} className="hidden border-t border-line-warm md:block">
        <div className="vb-shell scroll-row flex items-center gap-6">
          <span className="contents xl:hidden">{primary}<span aria-hidden="true" className="h-5 w-px shrink-0 bg-line-warm" /></span>
          {browseEntries(cats).map((e) => { const active = e.tags.length ? pathname === '/products' && params.get('tags') === e.tags.join(',') : catActive(e.category); return <a key={e.key} className={catLink(active)} href={href(browseHref(e))} aria-current={active ? 'page' : undefined}>{e.name}</a> })}
        </div>
      </nav>
    </header>
    <MenuSheet open={menu} onClose={closeMenu} categories={cats} returnFocus={focusMenuButton} />
  </>
}

const footerCols: { title: MessageKey; links: [MessageKey, string][] }[] = [
  { title: 'footer.shop', links: [['nav.shopAll', '/products'], ['nav.bazaarDays', BAZAAR_DAYS_PATH], ['nav.meetMakers', '/makers'], ['nav.shopLocal', '/local'], ['footer.personalized', '/products?tags=personalized']] },
  { title: 'footer.sell', links: [['nav.openShop', '/sell'], ['footer.founding', '/sell#founding'], ['help.sellerPolicy', '/help/seller-policy'], ['nav.myShopDashboard', '/studio']] },
  { title: 'footer.help', links: [['help.buyerPromise', '/help/buyer-promise'], ['help.shippingReturns', '/help/shipping-returns'], ['help.prohibited', '/help/prohibited-items'], ['help.report', '/help/report'], ['help.contact', '/help/contact']] },
  { title: 'footer.account', links: [['account.signIn', '/login'], ['account.createAccount', '/register'], ['account.myOrders', '/account'], ['account.saved', '/account/saved']] },
]
const paymentMethods = ['Visa', 'Mastercard', 'Amex', 'Apple Pay', 'Google Pay']

export function Footer() {
  const t = useT()
  const flink = 'inline-flex min-h-8 items-center text-[14px] text-band-ink no-underline hover:text-white hover:underline focus-visible:outline-white'
  // The phone bottom nav (below 640px) is fixed; the footer leaves room for it.
  return <footer className="bg-band text-band-ink max-[39.99rem]:pb-[calc(64px+env(safe-area-inset-bottom))]">
    <div className="mx-auto grid max-w-[1240px] grid-cols-2 gap-x-6 gap-y-8 px-4 pb-8 pt-10 md:px-6 md:py-12 lg:grid-cols-[1.6fr_repeat(4,1fr)] lg:gap-10">
      <div className="col-span-2 lg:col-span-1">
        <div className="flex items-center gap-2.5"><Brand onDark /><span className="text-[20px] font-semibold text-white">VoxBooths</span></div>
        <p className="m-0 mt-3 max-w-[280px] text-[14px] leading-relaxed">{t('footer.tagline')}</p>
      </div>
      {footerCols.map((c) => <div key={c.title} className="flex flex-col items-start gap-1">
        <h2 className="m-0 mb-1.5 font-sans text-[12px] font-semibold uppercase tracking-[.1em] text-white">{t(c.title)}</h2>
        {c.links.map(([name, path]) => <a key={name} className={flink} href={href(path)}>{t(name)}</a>)}
      </div>)}
    </div>
    <div className="mx-auto flex max-w-[1240px] flex-col gap-4 border-t border-[light-dark(#22324A,#1F2227)] px-4 pb-7 pt-5 text-[13px] md:px-6 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
      <ul aria-label={t('footer.payments')} className="m-0 flex list-none flex-wrap gap-2 p-0">
        {paymentMethods.map((m) => <li key={m} className="rounded-md border border-[light-dark(#3A4A62,#33373E)] px-2.5 py-1 text-band-ink">{m}</li>)}
      </ul>
      {/* Region and language sit together where people look for them in a footer. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><span>{t('footer.region')}</span><LanguageOptions tone="band" /></div>
      <span>{t('footer.rights', { year: new Date().getFullYear() })} · <a className={flink + ' text-[13px]'} href={href('/help/about')}>{t('help.about')}</a> · <a className={flink + ' text-[13px]'} href={href('/help/terms')}>{t('help.terms')}</a> · <a className={flink + ' text-[13px]'} href={href('/help/privacy')}>{t('help.privacy')}</a></span>
    </div>
  </footer>
}

/** Phone-only tab bar (below 640px) on buyer pages. Tablets and desktops use the full header. */
export function BottomNav({ pathname }: { pathname: string }) {
  const saved = useSaved(), t = useT()
  const [hash, setHash] = useState('')
  // The hash is read after mount and on hash changes, never during render (no hydration mismatch).
  useEffect(() => { const read = () => setHash(window.location.hash); read(); window.addEventListener('hashchange', read); return () => window.removeEventListener('hashchange', read) }, [pathname])
  const live = pathname === '/' && hash === '#open-now'
  const links = [
    { name: t('tabs.home'), path: '/', icon: Home, current: pathname === '/' && !live },
    { name: t('tabs.shop'), path: '/products', icon: LayoutGrid, current: isCurrent(pathname, '/products') },
    { name: t('tabs.live'), path: LIVE_PATH, icon: Radio, current: live, live: true },
    { name: t('tabs.saved'), path: '/account/saved', icon: Heart, current: isCurrent(pathname, '/account/saved'), badge: saved.ids.length },
    { name: t('tabs.account'), path: '/account', icon: UserRound, current: isCurrent(pathname, '/account') && !isCurrent(pathname, '/account/saved') },
  ]
  return <nav data-bottom-nav aria-label={t('tabs.label')} className="[view-transition-name:vb-tabbar] fixed inset-x-0 bottom-0 z-30 flex h-[calc(64px+env(safe-area-inset-bottom))] border-t border-line-warm bg-surface pb-[env(safe-area-inset-bottom)] min-[40rem]:hidden">
    {links.map(({ name, path, icon: Icon, badge, current, live: isLive }) =>
      <a key={name} href={href(path)} aria-current={current ? 'page' : undefined} aria-label={badge ? t('tabs.badge', { name, count: badge }) : undefined}
        className={'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[12px] no-underline ' + (current ? 'font-bold text-navy' : isLive ? 'font-semibold text-live-ink' : 'font-medium text-[light-dark(#5B6575,#A1A9B6)]')}>
        {current && <span aria-hidden="true" className="absolute inset-x-[22%] top-0 h-[3px] rounded-b-full bg-navy" />}
        <span className="relative"><Icon size={22} strokeWidth={current ? 2.2 : 1.8} aria-hidden="true" />{isLive && <span aria-hidden="true" className="absolute -end-1 -top-0.5 size-2 rounded-full bg-live" />}<CountBadge value={badge || 0} /></span>{name}
      </a>)}
  </nav>
}

export function SectionHeading({ eyebrow, title, body, link, linkText }: { eyebrow?: ReactNode; title: ReactNode; body?: ReactNode; link?: string; linkText?: string }) {
  const t = useT()
  return <div className="mb-5 flex items-end justify-between gap-4 md:mb-6">
    <div className="min-w-0">
      {eyebrow && <p className="m-0 mb-2 text-[11px] font-bold uppercase tracking-[.13em] text-vb-blue-text">{eyebrow}</p>}
      <h2 className="m-0 font-display text-[24px] leading-tight md:text-[30px]">{title}</h2>
      {body && <p className="m-0 mt-1.5 text-sm leading-relaxed text-muted">{body}</p>}
    </div>
    {link && <a className="flex min-h-11 shrink-0 items-center gap-1.5 text-sm font-semibold text-vb-link no-underline hover:underline" href={href(link)}>{linkText ?? t('common.viewAll')} <ArrowRight size={16} aria-hidden="true" className="rtl:-scale-x-100" /></a>}
  </div>
}
export function PageIntro({ eyebrow, title, description, children }: { eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; children?: ReactNode }) {
  return <div className="vb-page-intro">{eyebrow && <span className="vb-eyebrow">{eyebrow}</span>}<h1>{title}</h1>{description && <p>{description}</p>}{children}</div>
}
export function Breadcrumbs({ items }: { items: { name: string; path?: string }[] }) {
  const t = useT()
  return <nav aria-label={t('common.breadcrumb')} className="mb-4 md:mb-6">
    <ol className="m-0 flex list-none flex-wrap items-center gap-x-2 gap-y-1 p-0 text-[13px] text-muted">
      <li><a className="inline-flex min-h-6 items-center no-underline hover:text-vb-link hover:underline" href={href('/')}>{t('nav.home')}</a></li>
      {items.map((item, i) => <li key={i} className="flex min-w-0 items-center gap-2"><span aria-hidden="true">/</span>
        {item.path ? <a className="inline-flex min-h-6 items-center no-underline hover:text-vb-link hover:underline" href={href(item.path)}>{item.name}</a> : <span aria-current="page" className="truncate text-ink">{item.name}</span>}</li>)}
    </ol>
  </nav>
}
