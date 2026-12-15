'use client'
import { useState, type ReactNode } from 'react'
import { Star, BadgeCheck, ShieldCheck } from 'lucide-react'
import { formatDate } from '../lib/format'

export function Stars({ value, size = 14, label = true, count }: { value: number | null | undefined; size?: number; label?: boolean; count?: number }) {
  if (value == null) return null
  const full = Math.round(value)
  return <span className="vb-stars" aria-label={`Rated ${value} out of 5${count != null ? `, ${count} reviews` : ''}`}>
    {[1, 2, 3, 4, 5].map((i) => <Star key={i} size={size} fill={i <= full ? 'currentColor' : 'none'} aria-hidden="true" />)}
    {label && <b>{Number(value).toFixed(1)}</b>}{count != null && <small>({count})</small>}
  </span>
}

export function StarInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [hover, setHover] = useState(0)
  return <div className="vb-star-input" role="radiogroup" aria-label="Your rating" onMouseLeave={() => setHover(0)}>
    {[1, 2, 3, 4, 5].map((i) => <button key={i} type="button" role="radio" aria-checked={value === i} aria-label={`${i} star${i > 1 ? 's' : ''}`}
      onMouseEnter={() => setHover(i)} onClick={() => onChange(i)}><Star size={24} fill={i <= (hover || value) ? 'currentColor' : 'none'} /></button>)}
  </div>
}

export function VerifiedBadge({ compact = false }: { compact?: boolean }) {
  return <span className="vb-verified" title="VoxBooths verified this seller’s identity and business details"><BadgeCheck size={compact ? 13 : 15} /> {compact ? 'Verified' : 'Verified seller'}</span>
}

/** WP8: every review comes from a delivered order. An older API without the field still means a verified purchase. */
export function VerifiedPurchase() {
  return <span data-verified-purchase className="inline-flex items-center gap-1 rounded-full bg-success-wash px-2 py-0.5 text-[11px] font-semibold text-success"
    title="This buyer received the item through a VoxBooths order"><ShieldCheck size={12} aria-hidden="true" /> Verified purchase</span>
}

/** Up to 3 review photos (WP8). Each opens full size in a new tab; the alt text names whose photo it is. */
export function ReviewPhotos({ photos, author }: { photos?: unknown; author?: string }) {
  const list = (Array.isArray(photos) ? photos : []).filter((p): p is string => typeof p === 'string').slice(0, 3)
  if (!list.length) return null
  // Not a nested <ul>: the review list's legacy `li` card style would apply to it.
  return <div data-review-photos className="mt-3 flex flex-wrap gap-2">
    {list.map((src, i) => <a key={src} href={src} target="_blank" rel="noopener" className="block size-20 overflow-hidden rounded-lg border border-line bg-photo md:size-24">
      <img src={src} alt={`Photo ${i + 1} from ${author || 'a buyer'}’s review`} loading="lazy" decoding="async" className="size-full object-cover" />
    </a>)}
  </div>
}

export function ReviewList({ reviews, showProduct = false, empty = 'No reviews yet.' }: { reviews: any[]; showProduct?: boolean; empty?: ReactNode }) {
  if (!reviews?.length) return <p className="vb-muted-note">{empty}</p>
  return <ul className="vb-review-list">{reviews.map((r) => <li key={r.id}>
    <div className="vb-review-head"><Stars value={r.rating} label={false} /><b>{r.authorName}</b><small>{formatDate(r.createdAt)}</small>{r.verifiedPurchase !== false && <VerifiedPurchase />}</div>
    {showProduct && r.productTitle && <small className="vb-review-product">{r.productTitle}</small>}
    {r.body && <p>{r.body}</p>}
    <ReviewPhotos photos={r.photos} author={r.authorName} />
    {r.reply && <div className="vb-review-reply"><b>Reply from the maker</b><p>{r.reply}</p></div>}
  </li>)}</ul>
}
