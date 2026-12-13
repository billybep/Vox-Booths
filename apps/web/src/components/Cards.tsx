'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Bookmark, ImageIcon, Tag } from 'lucide-react'
import { shopMetaLine } from '@voxbazaar/shared'
import { useSaved } from '../state/saved'
import { formatCents } from '../lib/format'
import { href } from '../lib/router'
import { Stars, VerifiedBadge } from './Reviews'
import { RevealCard } from '../motion/RevealCard'

const stockOf = (p: any) => (p.variants?.options?.some((o: any) => o.stock != null) ? p.variants.options.reduce((a: number, o: any) => a + (o.stock ?? 0), 0) : p.stock)

/**
 * The one way to show a photo. The frame takes its size from its parent, never from the file, so the
 * page doesn't move while photos load. Photos below the fold load lazily and fade in once decoded;
 * `eager` photos (top of the page) load first with high priority and appear without a fade.
 * A missing or broken file shows a quiet image mark in the photo tone, never the browser's
 * broken-image icon; `fallback` replaces that mark (a shop's initial for a missing logo).
 * `srcSet`/`sizes` pass through to the <img> for files that come in several widths (the home hero).
 * `alt=""` marks a decorative photo, e.g. one next to its own title: its placeholder is hidden from
 * screen readers too.
 */
export function Media({ src, alt, className = '', eager = false, fallback, srcSet, sizes }: { src?: string | null; alt: string; className?: string; eager?: boolean; fallback?: ReactNode; srcSet?: string; sizes?: string }) {
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const img = useRef<HTMLImageElement>(null)
  useEffect(() => {
    setFailed(false)
    const el = img.current
    if (!el) return
    // Still downloading: hide it until onLoad so it fades in. (Server-rendered markup starts visible,
    // so photos show without JavaScript too.)
    if (!el.complete) { if (!eager) setLoading(true); return }
    // Already settled before hydration: a failure then never reached onError, so check it here.
    let live = true
    el.decode().catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [src, eager])
  return <div className={'vb-media ' + className}>{!failed && src
    ? <img ref={img} src={src} srcSet={srcSet} sizes={sizes} alt={alt} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : undefined} decoding="async"
        data-loading={loading || undefined} onLoad={() => setLoading(false)} onError={() => { setLoading(false); setFailed(true) }} />
    : fallback ?? <div className="vb-photo-fallback" {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}><ImageIcon strokeWidth={1.5} aria-hidden="true" /></div>}</div>
}

/** One badge per card, most important first. */
const badgeFor = (p: any): { label: string; tone?: 'warn' } | null => {
  const st = stockOf(p)
  if (st === 0) return { label: 'Sold out', tone: 'warn' }
  if (st != null && st <= 3) return { label: `Only ${st} left`, tone: 'warn' }
  if (p.personalization) return { label: 'Personalizable' }
  if (p.tags?.includes('made-to-order')) return { label: 'Made to order' }
  if (p.tags?.includes('vintage')) return { label: 'Vintage' }
  if (p.salePriceCents != null) return { label: 'Sale' }
  return null
}

export function ProductGrid({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <ul className={'m-0 grid list-none grid-cols-2 gap-x-3 gap-y-7 p-0 sm:gap-x-4 md:grid-cols-3 lg:grid-cols-4 ' + className}>{children}</ul>
}

/**
 * Product listing card. The title link stretches over the whole card, so the card is one
 * large target; the save button sits above it as its own 44px control.
 */
export function ProductCard({ product: p, showShop = true, eager = false }: { product: any; showShop?: boolean; eager?: boolean }) {
  const saved = useSaved()
  const isSaved = saved.has(p.slug)
  const badge = badgeFor(p)
  return <RevealCard><article className="group relative flex h-full flex-col rounded-xl has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-4 has-[a:focus-visible]:outline-vb-blue">
    <div className="relative aspect-square overflow-hidden rounded-xl bg-photo">
      <Media src={p.images?.[0]} alt="" eager={eager} className="size-full transition-transform duration-(--vb-duration-slow) ease-vb group-hover:scale-[1.03] motion-reduce:transition-none" />
      {badge && <span className={'absolute left-2 top-2 rounded-full px-2.5 py-1 text-[11px] font-bold leading-none shadow-sm ' + (badge.tone === 'warn' ? 'bg-warn-wash text-warn' : 'bg-surface/95 text-chip-deep')}>{badge.label}</span>}
    </div>
    <button type="button" onClick={() => saved.toggle(p.slug)} aria-pressed={isSaved} aria-label={isSaved ? `Remove ${p.title} from saved items` : `Save ${p.title}`}
      className={'btn-reset absolute right-1.5 top-1.5 z-10 grid size-11 place-items-center rounded-full bg-surface/95 shadow-[0_1px_4px_rgba(16,36,72,.18)] hover:text-vb-link ' + (isSaved ? 'text-[light-dark(#AF2749,#FF7D97)]' : 'text-ink')}>
      <Bookmark size={18} fill={isSaved ? 'currentColor' : 'none'} />
    </button>
    <div className="flex flex-1 flex-col gap-1 px-0.5 pt-2.5 [&_.vb-stars]:m-0">

      <h3 className="m-0 line-clamp-2 text-[14px] font-medium leading-snug tracking-normal text-ink">
        <a href={href('/product/' + p.slug)} className="text-inherit no-underline outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] group-hover:underline">{p.title}</a>
      </h3>
      <p className="m-0 flex flex-wrap items-baseline gap-x-1.5 text-[15px] font-bold text-ink">
        {p.hasPriceRange && <span className="text-xs font-semibold text-muted">From</span>}{formatCents(p.fromPriceCents ?? p.salePriceCents ?? p.priceCents)}
        {p.salePriceCents != null && !p.hasPriceRange && <s className="text-xs font-medium text-muted">{formatCents(p.priceCents)}</s>}
      </p>
      {p.ratingCount > 0 && <Stars value={p.ratingAvg} count={p.ratingCount} size={12} />}
      {showShop && p.shop && <p className="m-0 truncate text-xs text-muted">{p.shop.name} · {p.shop.city}, {p.shop.state}</p>}
      {p.freeShipping && <p className="m-0 text-xs font-semibold text-success">Free shipping</p>}
    </div>
  </article></RevealCard>
}

/**
 * The image of a Home "Shop by category" tile. A category without a photo gets a styled tile on the brand tokens
 * carrying its own name, rather than the generic gray photo placeholder, which reads as a broken image in a row of
 * five. Products keep the shared placeholder: a missing product photo is a missing photo.
 */
export function CategoryTileImage({ name, image }: { name: string; image?: string | null }) {
  const motion = 'size-full transition-transform duration-(--vb-duration-slow) ease-vb group-hover:scale-[1.03] motion-reduce:transition-none'
  return <div className="aspect-[4/3] overflow-hidden rounded-xl bg-photo">
    <Media src={image} alt="" className={motion} fallback={
      <div className="grid size-full place-content-center justify-items-center gap-1.5 bg-vb-wash px-3 text-center">
        <Tag size={22} strokeWidth={1.5} aria-hidden="true" className="text-vb-blue-text" />
        <span className="text-[13px] font-semibold leading-tight text-chip-deep">{name}</span>
      </div>} />
  </div>
}

export function ShopCard({ shop, eager = false }: { shop: any; eager?: boolean }) {
  return <RevealCard><article className="vb-booth-card">
    <a href={href('/shop/' + shop.slug)} aria-label={`Visit ${shop.name}`}><Media src={shop.cover} alt={`${shop.name} storefront`} eager={eager} className="vb-booth-image" /></a>
    <div className="vb-booth-content">
      <span className="vb-category-label">{shop.city}, {shop.stateName || shop.state}{shop.founding ? ' · Founding Maker' : ''}</span>
      <div className="vb-shop-trust">{shop.verified && <VerifiedBadge compact />}{shop.ratingCount > 0 && <Stars value={shop.ratingAvg} count={shop.ratingCount} size={12} />}</div>
      <h3><a href={href('/shop/' + shop.slug)}>{shop.name}</a></h3>
      <p>{shop.tagline || shop.story}</p>
      <span className="vb-shop-tag">{shopMetaLine(shop)}</span>
      <a className="vb-card-action" href={href('/shop/' + shop.slug)}><span>Visit booth</span><ArrowUpRight size={17} /></a>
    </div>
  </article></RevealCard>
}
