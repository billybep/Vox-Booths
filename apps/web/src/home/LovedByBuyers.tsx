'use client'
import { Star } from 'lucide-react'
import { Media } from '../components/Cards'
import { Stars, VerifiedPurchase } from '../components/Reviews'
import { href } from '../lib/router'
import { HomeHeading, focusRing } from './ui'
import { useIntlLocale, useT, type MessageKey } from '../i18n'

// "Loved by buyers": social proof from real marketplace data only (GET /api/home → proof, apps/api/src/lib/home-proof.ts).
// Nothing here is invented: the counts are live, and each quote is a published, verified-purchase review of 4+ stars.
// A figure below its floor is left out (small numbers read as a weak shop, not as proof), and the band hides itself
// when nothing is left.
export interface HomeProof {
  makers: number; listings: number; states: number; reviewCount: number; averageRating: number | null
  reviews: { id: string; authorName: string; rating: number; body: string; createdAt: string; product: { slug: string; title: string; image: string | null }; shop: { slug: string; name: string } }[]
}
const FLOOR = { makers: 5, listings: 20, states: 2, reviews: 5 }

export function LovedByBuyers({ proof }: { proof: HomeProof | null | undefined }) {
  const t = useT(), intl = useIntlLocale()
  if (!proof) return null
  const num = (n: number, decimals = 0) => new Intl.NumberFormat(intl, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(n)
  const stats: { key: string; value: string; label: MessageKey; star?: boolean }[] = [
    ...(proof.makers >= FLOOR.makers ? [{ key: 'makers', value: num(proof.makers), label: 'proof.makers' as MessageKey }] : []),
    ...(proof.listings >= FLOOR.listings ? [{ key: 'listings', value: num(proof.listings), label: 'proof.listings' as MessageKey }] : []),
    ...(proof.states >= FLOOR.states ? [{ key: 'states', value: num(proof.states), label: 'proof.states' as MessageKey }] : []),
    ...(proof.averageRating != null && proof.reviewCount >= FLOOR.reviews ? [{ key: 'rating', value: num(proof.averageRating, 1), label: 'proof.rating' as MessageKey, star: true }] : []),
  ]
  if (!stats.length && !proof.reviews.length) return null
  return <section aria-labelledby="proof-title" className="mx-auto max-w-[1240px] px-4 pb-2 pt-[26px] md:px-6 md:py-10" data-proof>
    <HomeHeading id="proof-title" title={t('proof.title')} body={t('proof.body')} />
    {stats.length > 0 && <ul aria-label={t('proof.title')} className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-4 md:gap-4">
      {stats.map((s) => <li key={s.key} className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface px-4 py-4 md:px-5">
        <span className="flex items-center gap-1.5 font-display text-[28px] font-semibold leading-none text-navy md:text-[34px]">{s.star && <Star size={22} aria-hidden="true" className="fill-[#E8A33D] text-[#E8A33D]" />}<bdi>{s.value}</bdi></span>
        <span className="mt-1 text-[13px] leading-snug text-muted md:text-sm"> {s.key === 'rating' ? t(s.label, { count: num(proof.reviewCount) }) : t(s.label)}</span>
      </li>)}
    </ul>}
    {proof.reviews.length > 0 && <ul aria-label={t('proof.recent')} className="m-0 mt-4 grid list-none gap-3 p-0 md:mt-5 md:grid-cols-3 md:gap-4">
      {proof.reviews.map((r) => <li key={r.id} className="min-w-0"><figure className="m-0 flex h-full min-w-0 flex-col rounded-2xl border border-line bg-surface p-5">
        <div className="flex items-center justify-between gap-2"><Stars value={r.rating} label={false} /><VerifiedPurchase /></div>
        <blockquote className="m-0 mt-3 flex-1 text-[15px] leading-relaxed text-ink" dir="auto">“{r.body}”</blockquote>
        <figcaption className="mt-4 flex items-center gap-3 border-t border-line pt-4">
          <a href={href('/product/' + r.product.slug)} className={'shrink-0 rounded-lg ' + focusRing} aria-label={r.product.title}>
            <Media src={r.product.image} alt="" className="size-12 overflow-hidden rounded-lg bg-[light-dark(#EFE6D9,#201D19)]" />
          </a>
          <span className="min-w-0 text-[13px] leading-snug">
            <b className="block font-semibold text-ink"><bdi>{r.authorName || t('proof.buyer')}</bdi></b>
            <span className="block truncate text-muted">{t.rich('proof.on', { product: <a href={href('/product/' + r.product.slug)} className="text-muted underline-offset-2 hover:underline"><bdi>{r.product.title}</bdi></a>, shop: <a href={href('/shop/' + r.shop.slug)} className="text-muted underline-offset-2 hover:underline"><bdi>{r.shop.name}</bdi></a> })}</span>
          </span>
        </figcaption>
      </figure></li>)}
    </ul>}
  </section>
}
