'use client'
import { Heart } from 'lucide-react'
import { Media } from '../components/Cards'
import { useSaved } from '../state/saved'
import { formatCents } from '../lib/format'
import { href } from '../lib/router'
import type { HomeProduct } from './types'
import { LiveBadge } from './LiveBadge'
import { focusRing } from './ui'
import { RevealCard } from '../motion/RevealCard'
import { useT } from '../i18n'

/**
 * Homepage product card. The price is the backend's integer cents, formatted for display only.
 * The Live badge shows only when the maker is live. Saved state comes from useSaved(), which reads
 * storage after mount, so the heart never causes a hydration mismatch.
 */
export function ProductCard({ product: p, live = false, eager = false }: { product: HomeProduct; live?: boolean; eager?: boolean }) {
  const t = useT()
  const saved = useSaved()
  const isSaved = saved.ready && saved.has(p.slug)
  const madeToOrder = p.tags?.includes('made-to-order')
  const price = p.fromPriceCents ?? p.salePriceCents ?? p.priceCents
  const rated = (p.ratingCount ?? 0) > 0 && p.ratingAvg != null
  const rating = rated ? <><span aria-hidden="true">★ {p.ratingAvg!.toFixed(1)}</span><span className="vb-sr-only">{t('card.rated', { value: p.ratingAvg!.toFixed(1) })}</span></> : null
  return <RevealCard><article className="group relative flex h-full flex-col">
    <div className="relative aspect-square overflow-hidden rounded-[10px] bg-[light-dark(#EFE6D9,#201D19)] md:rounded-xl">
      <Media src={p.images?.[0]} alt={p.title} eager={eager} className="size-full transition-transform duration-(--vb-duration-slow) ease-vb group-hover:scale-[1.03] motion-reduce:transition-none" />
      {live && <LiveBadge className="absolute start-2 top-2 md:start-2.5 md:top-2.5" />}
      <a href={href('/product/' + p.slug)} tabIndex={-1} aria-hidden="true" className="absolute inset-x-2.5 bottom-2.5 hidden h-9 items-center justify-center rounded-full bg-surface/95 text-[13px] font-semibold text-navy no-underline md:group-hover:flex">{t('card.quickView')}</a>
    </div>
    <button type="button" onClick={() => saved.toggle(p.slug)} aria-pressed={isSaved} aria-label={t(isSaved ? 'card.unsaveHome' : 'card.save', { title: p.title })}
      className={'btn-reset absolute end-0.5 top-0.5 z-10 grid size-11 place-items-center rounded-full hover:text-live-ink ' + focusRing + ' ' + (isSaved ? 'text-live-ink' : 'text-navy')}>
      <Heart size={18} strokeWidth={1.8} fill={isSaved ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
    <div className="flex flex-1 flex-col pt-2 md:pt-2.5">
      <h3 className="m-0 text-[14px] font-medium leading-snug text-navy">
        <a href={href('/product/' + p.slug)} className={'rounded text-inherit no-underline hover:underline ' + focusRing} dir="auto">{p.title}</a>
      </h3>
      {p.shop && <p className="m-0 hidden text-[13px] text-ink-2 md:block"><bdi>{p.shop.name}</bdi></p>}
      {/* Phone: one short line. From md: rating (count) · ships from. */}
      <p className="m-0 text-[13px] text-ink-2 md:hidden">{[rated ? <span key="r">{rating}</span> : null, p.shop?.state ? t('card.shipsFrom', { state: p.shop.state }) : null].filter(Boolean).flatMap((x, i) => i ? [' · ', x] : [x])}</p>
      <p className="m-0 mt-1 hidden text-[13px] text-ink-warm md:block">{rated && <>{rating} ({p.ratingCount}<span className="vb-sr-only">{t('card.reviewsSr')}</span>)</>}{rated && p.shop?.state ? ' · ' : ''}{p.shop?.state ? t('card.shipsFrom', { state: p.shop.state }) : ''}</p>
      <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-2 pt-0.5 md:pt-1">
        <p className="m-0 text-[14px] font-semibold text-navy md:text-[15px]">{p.hasPriceRange && <span className="text-[13px] font-medium text-ink-2">{t('common.from')} </span>}<bdi dir="ltr">{formatCents(price)}</bdi></p>
        <p className="m-0 text-[13px] text-ink-2">{t(madeToOrder ? 'card.madeToOrder' : 'card.readyToShip')}</p>
      </div>
    </div>
  </article></RevealCard>
}
