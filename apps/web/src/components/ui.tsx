'use client'
import type { ComponentType, ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { AlertCircle, LockKeyhole, LogIn, RefreshCw, Search, WifiOff } from 'lucide-react'
import { formatCents } from '../lib/format'
import { href, navigate } from '../lib/router'
import type { Resource } from '../lib/useResource'
import { useLocale, useT, type MessageKey } from '../i18n'
import { apiText, localizeError } from '../i18n/apiText'
import { describeError, isStaffReauth, SIGN_IN_AGAIN, STAFF_REAUTH_MESSAGE, staffSignInPath } from '../lib/errorDisplay'

// Read at click time (not during render) so no Suspense boundary is needed for search params.
const signInAgain = () => navigate(staffSignInPath(typeof window === 'undefined' ? null : window.location.pathname + window.location.search))

/** Older grid skeleton, still used by a few pages. New code uses <Skeleton variant="grid" />. */
export function LoadingGrid({ count = 8 }: { count?: number }) {
  const t = useT()
  return <div className="vb-skeleton-grid" aria-label={t('common.loading').replace('…', '')} aria-live="polite">{Array.from({ length: count }, (_, i) => <div className="vb-skeleton" key={i}><div /><span /><small /></div>)}</div>
}

/** Small spinner for short actions (saving, checking). Pages that are loading content use <Skeleton />. */
export function LoadingBlock({ label }: { label?: string }) {
  const t = useT()
  label ??= t('common.loading')
  return <div className="vb-app-loading" role="status" aria-live="polite"><span className="vb-spinner" aria-hidden="true" />{label}</div>
}

// Same bone colour and pulse as the existing card skeletons; the pulse stops when "reduce motion" is on.
const bone = 'rounded bg-bone'
const pulse = 'animate-pulse motion-reduce:animate-none'

export type SkeletonVariant = 'grid' | 'list' | 'detail'

/**
 * One loading placeholder for whole pages and sections, in three shapes:
 * - `grid`: product cards (same grid as ProductGrid; pass column classes in `className`, e.g. "md:grid-cols-4")
 * - `list`: rows of a list or table (orders, listings, users)
 * - `detail`: a product page (gallery + title, price and buttons)
 */
export function Skeleton({ variant = 'grid', count, className = '', label, plain = false }: { variant?: SkeletonVariant; count?: number; className?: string; label?: string; /** list only: no card border, for use inside a panel that already has one */ plain?: boolean }) {
  const t = useT()
  const status = <span className="sr-only">{label ?? t('common.loading')}</span>
  if (variant === 'list') return <div role="status" aria-live="polite" className={(plain ? '' : 'overflow-hidden rounded-2xl border border-line bg-surface ') + className}>{status}
    <ul aria-hidden="true" className={'m-0 list-none p-0 ' + pulse}>{Array.from({ length: count ?? 5 }, (_, i) => <li key={i} className={'flex min-h-16 items-center gap-3 border-b border-line py-3 last:border-0 ' + (plain ? '' : 'px-4')}>
      <div className={'size-10 shrink-0 rounded-lg bg-bone'} />
      <div className="min-w-0 flex-1"><div className={'h-3 w-3/5 ' + bone} /><div className={'mt-2 h-3 w-2/5 ' + bone} /></div>
      <div className={'hidden h-3 w-16 sm:block ' + bone} />
    </li>)}</ul></div>
  if (variant === 'detail') return <div role="status" aria-live="polite" className={className}>{status}
    <div aria-hidden="true" className={'grid gap-6 md:grid-cols-2 md:gap-10 ' + pulse}>
      <div className="aspect-square rounded-2xl bg-bone" />
      <div><div className={'h-3 w-1/4 ' + bone} /><div className={'mt-4 h-7 w-4/5 ' + bone} /><div className={'mt-3 h-7 w-1/2 ' + bone} />
        <div className={'mt-6 h-5 w-1/4 ' + bone} />
        <div className={'mt-6 h-3 w-full ' + bone} /><div className={'mt-2 h-3 w-11/12 ' + bone} /><div className={'mt-2 h-3 w-3/4 ' + bone} />
        <div className="mt-8 h-12 w-full rounded-xl bg-bone" /></div>
    </div></div>
  return <div role="status" aria-live="polite">{status}
    <ul aria-hidden="true" className={'m-0 grid list-none grid-cols-2 gap-x-3 gap-y-7 p-0 sm:gap-x-4 md:grid-cols-3 lg:grid-cols-4 ' + pulse + ' ' + className}>{Array.from({ length: count ?? 8 }, (_, i) => <li key={i}>
      <div className="aspect-square rounded-xl bg-bone" /><div className={'mt-3 h-3 w-4/5 ' + bone} /><div className={'mt-2 h-3 w-1/3 ' + bone} />
    </li>)}</ul></div>
}

export function ErrorState({ error, onRetry, title }: { error: any; onRetry?: () => void; /** The page's own title for a missing (404) or forbidden (403) item; other errors keep their own. */ title?: string }) {
  const t = useT(), locale = useLocale()
  const view = describeError(error, title, usePathname())
  const Icon = view.kind === 'offline' ? WifiOff : view.kind === 'not-found' ? Search : view.kind === 'staff-reauth' || view.kind === 'forbidden' ? LockKeyhole : AlertCircle
  return <div className="vb-message" role="alert">
    <Icon size={35} />
    <h2>{apiText(locale, view.title)}</h2>
    <p>{apiText(locale, view.message)}</p>
    {view.action === 'sign-in' ? <button type="button" className="vb-button" onClick={signInAgain}><LogIn size={17} /> {SIGN_IN_AGAIN}</button>
      : view.action === 'back' ? <a className="vb-button" href={href(view.back.href)}>{apiText(locale, view.back.label)}</a>
      : view.action === 'retry' && onRetry && <button className="vb-button" onClick={onRetry}><RefreshCw size={17} /> {t('common.retry')}</button>}
  </div>
}

/** Calls to action for empty states, using the official UI terms (CLAUDE.md). */
export const EMPTY_CTA = {
  shopAll: { label: 'Shop All', href: '/products' },
  openYourShop: { label: 'Open Your Shop', href: '/sell' },
  meetTheMakers: { label: 'Meet the Makers', href: '/makers' },
  myShopDashboard: { label: 'My Shop Dashboard', href: '/studio' },
  marketplaceAdmin: { label: 'Marketplace Admin', href: '/admin' },
  dashboardProducts: { label: 'Go to Products', href: '/studio/products' },
} as const

type Cta = { label: string; href: string }

/**
 * Title, one short sentence and one clear next step.
 * - `cta`: the main link (usually from EMPTY_CTA); `secondary`: an optional second, outlined link.
 * - `action`: extra controls, e.g. a "Clear filters" or "Copy booth link" button.
 * - `children`: anything after the buttons, e.g. a status line.
 * - `compact`: the smaller tinted box used inside dashboard panels and page sections (same look as before).
 */
/** Shared CTA labels (EMPTY_CTA) shown in the buyer's language; any other label is passed through as given. */
const CTA_KEYS: Record<string, MessageKey> = { 'Shop All': 'nav.shopAll', 'Open Your Shop': 'nav.openShop', 'Meet the Makers': 'nav.meetMakers' }

export function EmptyState({ icon: Icon = Search, title, body, cta: rawCta, secondary: rawSecondary, action, compact = false, className = '', children }: { icon?: ComponentType<any>; title: ReactNode; body?: ReactNode; cta?: Cta; secondary?: Cta; action?: ReactNode; compact?: boolean; className?: string; children?: ReactNode }) {
  const t = useT()
  const tr = (c?: Cta) => (c && typeof c.label === 'string' && CTA_KEYS[c.label] ? { ...c, label: t(CTA_KEYS[c.label]) } : c)
  const cta = tr(rawCta), secondary = tr(rawSecondary)
  if (compact) return <div className={'rounded-xl bg-canvas px-4 py-8 text-center ' + className}>
    <Icon size={26} aria-hidden="true" className="mx-auto text-vb-blue-text" />
    <p className="m-0 mt-2 font-semibold text-ink">{title}</p>
    {body && <p className="m-0 mt-1 text-sm text-muted">{body}</p>}
    {(cta || secondary || action) && <div className="mt-4 flex flex-wrap justify-center gap-2">
      {cta && <a className="vbx-btn" href={href(cta.href)}>{cta.label}</a>}
      {secondary && <a className="vbx-btn-outline" href={href(secondary.href)}>{secondary.label}</a>}
      {action}
    </div>}
    {children}
  </div>
  return <div className={'vb-message ' + className}><Icon size={34} /><h2>{title}</h2>{body && <p>{body}</p>}
    {cta || secondary ? <div className="flex flex-wrap justify-center gap-2.5">
      {cta && <a className="vb-button" href={href(cta.href)}>{cta.label}</a>}
      {/* Same height, padding and type as .vb-button so the two buttons line up. */}
      {secondary && <a className="vb-outline-button min-h-12 gap-2.5 px-5 py-3 text-sm font-bold leading-[1.35]" href={href(secondary.href)}>{secondary.label}</a>}
      {action}
    </div> : action}{children}</div>
}

type SkeletonOption = SkeletonVariant | { variant?: SkeletonVariant; count?: number; className?: string; plain?: boolean }

/**
 * Renders loading / error / content for a useResource() result.
 * Pages pick the loading shape with `skeleton` ("grid", "list", "detail" or options); `loading` still allows a custom node.
 * With neither, the small spinner is shown (kept for short, non-page loads).
 */
export function Async<T>({ resource, loading, skeleton, children, errorTitle }: { resource: Resource<T>; loading?: ReactNode; skeleton?: SkeletonOption; errorTitle?: string; children: (data: T) => ReactNode }): ReactNode {
  if (resource.loading && !resource.data) return loading || (skeleton ? <Skeleton {...(typeof skeleton === 'string' ? { variant: skeleton } : skeleton)} /> : <LoadingBlock />)
  if (resource.error) return <ErrorState error={resource.error} onRetry={resource.reload} title={errorTitle} />
  return children(resource.data as T)
}

export function Price({ cents, compareAtCents, from = false, className = 'vb-price' }: { cents: number; compareAtCents?: number | null; from?: boolean; className?: string }) {
  const t = useT()
  return <div className={className}>
    {from && <span className="vb-price-from">{t('common.fromPrice')}</span>}{formatCents(cents)}
    {compareAtCents != null && compareAtCents > cents && <s className="vb-price-was">{formatCents(compareAtCents)}</s>}
  </div>
}

export function FieldError({ message, id }: { message?: string; id?: string }) {
  const locale = useLocale()
  return message ? <small className="vb-field-error" id={id} role="alert">{apiText(locale, message)}</small> : null
}

export function FormAlert({ error, success }: { error?: any; success?: ReactNode }) {
  const locale = useLocale()
  if (success) return <div className="vb-form-success" role="status">{success}</div>
  if (!error) return null
  // Same message and button as the Users page (adminUserChangeError), so staff see one version.
  if (isStaffReauth(error)) return <div className="vb-form-error" role="alert">{STAFF_REAUTH_MESSAGE} <button type="button" onClick={signInAgain}>{SIGN_IN_AGAIN}</button></div>
  return <div className="vb-form-error" role="alert">{apiText(locale, error.message) || String(error)}</div>
}

const STATUS_LABEL: Record<string, string> = {
  awaiting_shipment: 'Awaiting shipment', shipped: 'Shipped', delivered: 'Delivered', preparing_pickup: 'Preparing for pickup', ready_for_pickup: 'Ready for pickup',
  picked_up: 'Picked up', cancelled: 'Cancelled', refunded: 'Refunded', partially_refunded: 'Partially refunded', pending: 'Pending review', approved: 'Approved', rejected: 'Rejected',
  suspended: 'Suspended', published: 'Published', draft: 'Draft', removed: 'Removed', not_started: 'Not started', submitted: 'Submitted', verified: 'Verified',
  not_connected: 'Not connected', active: 'Active', open: 'Open', resolved: 'Resolved', dismissed: 'Dismissed',
}
export const statusLabel = (s: string) => STATUS_LABEL[s] || s

/** Order statuses buyers see, in the reader's language; other statuses keep the English label. */
const BUYER_STATUS: Record<string, MessageKey> = {
  awaiting_shipment: 'status.awaiting_shipment', shipped: 'status.shipped', delivered: 'status.delivered', preparing_pickup: 'status.preparing_pickup',
  ready_for_pickup: 'status.ready_for_pickup', picked_up: 'status.picked_up', cancelled: 'status.cancelled', refunded: 'status.refunded', partially_refunded: 'status.partially_refunded',
}
export function useStatusLabel() {
  const t = useT()
  return (s: string) => (BUYER_STATUS[s] ? t(BUYER_STATUS[s]) : statusLabel(s))
}
export { localizeError }
