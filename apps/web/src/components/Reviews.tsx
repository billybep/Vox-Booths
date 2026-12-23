'use client'
import { useState, type ReactNode } from 'react'
import { Star, BadgeCheck, ShieldCheck } from 'lucide-react'
import { formatDate } from '../lib/format'
import { useIntlLocale, useT } from '../i18n'

export function Stars({ value, size = 14, label = true, count }: { value: number | null | undefined; size?: number; label?: boolean; count?: number }) {
  const t = useT()
  if (value == null) return null
  const full = Math.round(value)
  return <span className="vb-stars" role="img" aria-label={count != null ? t('stars.ratedCount', { value, count }) : t('stars.rated', { value })}>
    {[1, 2, 3, 4, 5].map((i) => <Star key={i} size={size} fill={i <= full ? 'currentColor' : 'none'} aria-hidden="true" />)}
    {label && <b>{Number(value).toFixed(1)}</b>}{count != null && <small>({count})</small>}
  </span>
}

export function StarInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const t = useT()
  const [hover, setHover] = useState(0)
  return <div className="vb-star-input" role="radiogroup" aria-label={t('stars.yours')} onMouseLeave={() => setHover(0)}>
    {[1, 2, 3, 4, 5].map((i) => <button key={i} type="button" role="radio" aria-checked={value === i} aria-label={t.n('unit.stars', i)}
      onMouseEnter={() => setHover(i)} onClick={() => onChange(i)}><Star size={24} fill={i <= (hover || value) ? 'currentColor' : 'none'} /></button>)}
  </div>
}

export function VerifiedBadge({ compact = false }: { compact?: boolean }) {
  const t = useT()
  return <span className="vb-verified" title={t('verified.title')}><BadgeCheck size={compact ? 13 : 15} /> {t(compact ? 'verified.short' : 'verified.long')}</span>
}

/** WP8: every review comes from a delivered order. An older API without the field still means a verified purchase. */
export function VerifiedPurchase() {
  const t = useT()
  return <span data-verified-purchase className="inline-flex items-center gap-1 rounded-full bg-success-wash px-2 py-0.5 text-[11px] font-semibold text-success"
    title={t('verified.purchaseTitle')}><ShieldCheck size={12} aria-hidden="true" /> {t('verified.purchase')}</span>
}

/** Up to 3 review photos (WP8). Each opens full size in a new tab; the alt text names whose photo it is. */
export function ReviewPhotos({ photos, author }: { photos?: unknown; author?: string }) {
  const t = useT()
  const list = (Array.isArray(photos) ? photos : []).filter((p): p is string => typeof p === 'string').slice(0, 3)
  if (!list.length) return null
  // Not a nested <ul>: the review list's legacy `li` card style would apply to it.
  return <div data-review-photos className="mt-3 flex flex-wrap gap-2">
    {list.map((src, i) => <a key={src} href={src} target="_blank" rel="noopener" className="block size-20 overflow-hidden rounded-lg border border-line bg-photo md:size-24">
      <img src={src} alt={t('review.photoAlt', { n: i + 1, author: author || t('review.aBuyer') })} loading="lazy" decoding="async" className="size-full object-cover" />
    </a>)}
  </div>
}

export function ReviewList({ reviews, showProduct = false, empty }: { reviews: any[]; showProduct?: boolean; empty?: ReactNode }) {
  const t = useT(), locale = useIntlLocale()
  if (!reviews?.length) return <p className="vb-muted-note">{empty ?? t('review.none')}</p>
  return <ul className="vb-review-list">{reviews.map((r) => <li key={r.id}>
    <div className="vb-review-head"><Stars value={r.rating} label={false} /><b><bdi>{r.authorName}</bdi></b><small>{formatDate(r.createdAt, undefined, locale)}</small>{r.verifiedPurchase !== false && <VerifiedPurchase />}</div>
    {showProduct && r.productTitle && <small className="vb-review-product">{r.productTitle}</small>}
    {r.body && <p dir="auto">{r.body}</p>}
    <ReviewPhotos photos={r.photos} author={r.authorName} />
    {r.reply && <div className="vb-review-reply"><b>{t('review.reply')}</b><p dir="auto">{r.reply}</p></div>}
  </li>)}</ul>
}
