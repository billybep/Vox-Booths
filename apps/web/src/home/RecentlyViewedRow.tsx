'use client'
// Home page: "Recently viewed" for returning visitors (state/recent), in the home page's own card style. Hidden until
// this browser has opened a product page, and hidden if none of those products is still listed.
import { ProductCard } from './ProductCard'
import { HomeHeading } from './ui'
import { useRecent } from '../state/recent'
import { useProductsBySlugs } from '../lib/useProductsBySlugs'
import { useT } from '../i18n'

export function RecentlyViewedRow() {
  const t = useT()
  const recent = useRecent()
  const { items } = useProductsBySlugs(recent.ready ? recent.slugs.slice(0, 6) : [])
  if (!items.length) return null
  return <section aria-label={t('recent.title')} data-shelf={t('recent.title')} className="mx-auto max-w-[1240px] px-4 pb-2 pt-[26px] md:px-6 md:pb-4 md:pt-8">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 flex-1"><HomeHeading title={t('recent.title')} /></div>
      <button type="button" onClick={recent.clear} className="btn-reset min-h-11 shrink-0 text-[14px] font-semibold text-navy hover:text-vb-blue-text hover:underline">{t('recent.clear')}</button>
    </div>
    <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] md:gap-4">
      {items.map((p, i) => <li key={p.id} className={i >= 4 ? 'max-md:hidden' : undefined}><ProductCard product={p} /></li>)}
    </ul>
  </section>
}
