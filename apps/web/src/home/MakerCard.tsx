import { Media } from '../components/Cards'
import { href } from '../lib/router'
import type { HomeProduct, HomeShop } from './types'
import { RevealCard } from '../motion/RevealCard'
import { useT } from '../i18n'

/** Meet the makers card: cover, avatar, name, Live or "Opens <time>", state, tagline, 3 thumbnails. */
export function MakerCard({ shop, live, opensLabel, products }: { shop: HomeShop; live: boolean; opensLabel?: string; products: HomeProduct[] }) {
  const t = useT()
  const tagline = shop.tagline || shop.story
  // Only products that have a photo: never an empty grey box. No photos, no row.
  const thumbs = products.filter((p) => p.images?.[0]).slice(0, 3)
  return <RevealCard><a href={href('/shop/' + shop.slug)} className="group block h-full overflow-hidden rounded-[14px] border border-line-warm bg-surface text-navy no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vb-blue md:rounded-2xl">
    <Media src={shop.cover} alt="" className="h-[90px] w-full bg-[light-dark(#E6DCCD,#26221D)] md:h-[120px]" />
    <div className="px-3.5 pb-3.5 md:px-5 md:pb-5">
      <Media src={shop.logo} alt="" className="-mt-[26px] size-[52px] overflow-hidden rounded-full border-[3px] border-surface bg-cream md:-mt-8 md:size-16" />
      <div className="mt-2 flex items-baseline justify-between gap-2 md:mt-2.5">
        <h3 className="m-0 min-w-0 truncate text-[16px] font-semibold group-hover:underline md:text-[17px] rtl:text-right" dir="auto">{shop.name}</h3>
        {live ? <span className="shrink-0 text-[13px] font-semibold text-live-ink"><span aria-hidden="true">● </span>{t('live.badge')}</span>
          : opensLabel ? <span className="hidden shrink-0 text-[13px] text-ink-2 md:inline">{t.rich('maker.opens', { time: <bdi>{opensLabel}</bdi> })}</span> : null}
      </div>
      <p className="m-0 text-[13px] text-ink-2 md:text-[14px]">{shop.stateName || shop.state}{!live && opensLabel ? <span className="md:hidden"> · {t.rich('maker.opens', { time: <bdi>{opensLabel}</bdi> })}</span> : null}</p>
      {tagline && <p className="m-0 mb-2.5 mt-2 line-clamp-2 text-[14px] leading-normal text-ink-warm md:mb-3.5 md:mt-2.5 md:text-[15px]" dir="auto">"{tagline}"</p>}
      {thumbs.length > 0 && <ul aria-label={t('maker.productsBy', { name: shop.name })} className="m-0 grid list-none grid-cols-3 gap-1.5 p-0 md:gap-2">
        {thumbs.map((p) => <li key={p.id}><Media src={p.images?.[0]} alt={p.title} className="aspect-square overflow-hidden rounded-md bg-[light-dark(#EFE7DD,#201D19)] md:rounded-lg" /></li>)}
      </ul>}
    </div>
  </a></RevealCard>
}
