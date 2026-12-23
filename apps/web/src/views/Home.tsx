'use client'
import { useMemo } from 'react'
import { ArrowRight } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { LiveNowRow } from '../features/live'
import { href } from '../lib/router'
import { ErrorState } from '../components/ui'
import { getHomepageBazaarData, type HomepageBazaarData } from '../lib/mocks/bazaarDay'
import { siteImage, type SiteImage } from '@voxbazaar/shared'
import type { HomeCategory, HomeProduct, HomeShop } from '../home/types'
import { TopBar } from '../home/TopBar'
import { NextBazaarDayHero } from '../home/NextBazaarDayHero'
import { TrustBar } from '../home/TrustBar'
import { OpenNowRow } from '../home/OpenNowRow'
import { BazaarDaysMonth } from '../home/BazaarDaysMonth'
import { StoreHoursToday } from '../home/StoreHoursToday'
import { CategoryCircles } from '../home/CategoryCircles'
import { ProductCard } from '../home/ProductCard'
import { MakerCard } from '../home/MakerCard'
import { NewMakersRow } from '../home/NewMakersRow'
import { SellBand } from '../home/SellBand'
import { NewsletterBand } from '../home/NewsletterBand'
import { RecentlyViewedRow } from '../home/RecentlyViewedRow'
import { LovedByBuyers } from '../home/LovedByBuyers'
import { EmptyNote, HomeHeading, HomeSection, ScrollRow } from '../home/ui'
import { WordReveal } from '../motion/WordReveal'
import { TextArrow, flipRtl, useT } from '../i18n'

// Section order follows docs/DESIGN_BRIEF.md (Voxlumedia plan). Catalog data comes from the existing
// /api endpoints; Bazaar Days come from the API via getHomepageBazaarData(); live status and store hours are still mocked there.

function Skeletons({ count, className = '' }: { count: number; className?: string }) {
  return <div aria-hidden="true" className={'grid grid-cols-2 gap-4 ' + className}>{Array.from({ length: count }, (_, i) => <div key={i}><div className="aspect-square animate-pulse rounded-2xl bg-line-warm motion-reduce:animate-none" /><div className="mt-3 h-3 w-4/5 rounded bg-line-warm" /></div>)}</div>
}

const isThisMonth = (iso?: string, now = new Date()) => { if (!iso) return false; const d = new Date(iso); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() }

// Slide 2/2 of the hero (slide 1 is the event's maker photo or the admin's replacement).
// The built-in second hero photo is framed with its own crop; an uploaded one (Site images › home.hero2) uses the default.
const HERO_MORE_POSITION = 'object-[40%_55%]'

export function Home({ initialImages = null }: { initialImages?: Record<string, SiteImage> | null} = {}) {
  const t = useT()
  const categories = useResource<HomeCategory[]>(() => api.catalog.categories(), [])
  const home = useResource<any>(() => api.catalog.home(), [])
  const fresh = useResource<{ items: HomeProduct[] }>(() => api.catalog.products({ sort: 'newest', limit: 48 }), [])
  const allShops = useResource<HomeShop[]>(() => api.catalog.shops({}), [])
  const bazaar = useResource<HomepageBazaarData>(() => getHomepageBazaarData(), [])
  const banner = home.data?.banner
  // Photos managed in Marketplace Admin › Site images; the server-rendered copy is used until /api/home answers.
  const images: Record<string, SiteImage> | null = home.data?.images ?? initialImages

  const shops = useMemo(() => {
    const m = new Map<string, HomeShop>()
    for (const s of [...(allShops.data || []), ...(home.data?.featuredShops || [])]) m.set(s.slug, s)
    return m
  }, [allShops.data, home.data])
  const b = bazaar.data
  const liveSlugs = useMemo(() => new Set([...(b?.liveBooths || []).map((x) => x.shopSlug), ...(b?.storeHoursToday || []).filter((h) => h.liveNow).map((h) => h.shopSlug)]), [b])
  const hoursBySlug = useMemo(() => new Map((b?.storeHoursToday || []).map((h) => [h.shopSlug, h])), [b])

  const products: HomeProduct[] = fresh.data?.items || []
  const featured: HomeProduct[] = home.data?.featuredProducts || []
  const freshList = (featured.length ? featured : products).slice(0, 6)
  const byShop = useMemo(() => { const m = new Map<string, HomeProduct[]>(); for (const p of products) if (p.shop) m.set(p.shop.slug, [...(m.get(p.shop.slug) || []), p]); return m }, [products])
  const makers: HomeShop[] = (home.data?.featuredShops || []).slice(0, 3)
  const newMakers = (allShops.data || []).filter((s) => isThisMonth(s.createdAt)).sort((a, c) => String(c.createdAt).localeCompare(String(a.createdAt))).slice(0, 10)

  const loadError = categories.error || home.error || (fresh.error && !featured.length ? fresh.error : null)
  const retryFailed = () => { for (const r of [categories, fresh, home, allShops]) if (r.error) r.reload() }
  // Marketplace Admin › Site images can replace the hero photo; until then the event's maker photo is shown.
  const heroImg = siteImage(images, 'home.hero')
  const heroMaker = b?.heroMaker && heroImg.replaced && heroImg.src ? { ...b.heroMaker, photo: heroImg.src, alt: heroImg.alt } : b?.heroMaker ?? null
  const heroShop = b?.heroMaker ? shops.get(b.heroMaker.shopSlug) : undefined
  const hero2 = siteImage(images, 'home.hero2')
  const heroMore = hero2.replaced && hero2.src ? { src: hero2.src, alt: hero2.alt } : { src: hero2.src || '', alt: t('home.heroPhotoAlt'), position: HERO_MORE_POSITION }

  // The reference page is white; the rest of the store keeps the canvas grey.
  return <div className="flow-root bg-surface pb-16">
    <TopBar />
    {banner?.enabled && banner.title && <div className="vb-home-banner"><div className="vb-container"><b>{banner.title}</b>{banner.body && <span>{banner.body}</span>}{banner.linkUrl && <a href={banner.linkUrl}>{banner.linkText || t('common.learnMore')} <ArrowRight size={15} className={flipRtl} /></a>}</div></div>}

    <NextBazaarDayHero event={b?.nextEvent ?? null} heroMaker={heroMaker} morePhotos={heroMore.src ? [heroMore] : []}
      maker={heroShop ? { shop: heroShop, live: liveSlugs.has(heroShop.slug), activity: b?.liveBooths.find((x) => x.shopSlug === heroShop.slug)?.activity } : undefined} />
    <TrustBar />

    <LiveNowRow />
    {b && <OpenNowRow booths={b.liveBooths} shops={shops} />}

    <section id="bazaar-days" aria-label={t('home.monthDays')} className="scroll-mt-32 mx-auto max-w-[1240px] px-4 pb-2 pt-[26px] md:px-6 md:py-12">
      <div className="flex flex-col gap-[22px] md:flex-row md:flex-wrap md:gap-10">
        <div className="min-w-0 md:flex-[2_1_560px]">
          <h2 className="m-0 mb-3 font-display text-[26px] font-normal leading-tight text-navy md:mb-[18px] md:text-[34px]"><WordReveal text={t('home.monthDays')} /></h2>
          {b ? <BazaarDaysMonth events={b.monthEvents} nextId={b.nextEvent?.id} /> : <Skeletons count={2} />}
        </div>
        {b && <div className="min-w-0 md:flex-[1_1_320px]"><StoreHoursToday hours={b.storeHoursToday} shops={shops} /></div>}
      </div>
    </section>

    {loadError ? <HomeSection><ErrorState error={loadError} onRetry={retryFailed} /></HomeSection> : <>
      <section aria-labelledby="cat-title" className="mx-auto max-w-[1240px] px-4 pb-2 pt-[26px] md:px-6 md:pb-6 md:pt-4">
        <div className="mb-3.5 flex items-baseline justify-between md:mb-[22px]">
          <h2 id="cat-title" className="m-0 text-[13px] font-semibold uppercase tracking-[.12em] text-navy md:text-[15px]">{t('nav.byCategory')}</h2>
          <a href={href('/products')} className="hidden min-h-11 items-center text-[14px] font-semibold text-navy no-underline hover:text-vb-blue-text md:inline-flex">{t('common.viewAll')}&nbsp;<TextArrow /></a>
        </div>
        {categories.data ? (categories.data.length ? <CategoryCircles categories={categories.data} personalizedImage={siteImage(images, 'home.catPersonalized').src} /> : <EmptyNote>{t('home.categoriesSoon')}</EmptyNote>) : <Skeletons count={4} className="md:grid-cols-6" />}
      </section>

      <section aria-label={t('home.fresh')} className="mx-auto max-w-[1240px] px-4 pb-2 pt-[26px] md:px-6 md:py-10">
        <HomeHeading title={t('home.fresh')} body={<span className="hidden md:inline">{t('home.freshBody')}</span>} link="/products" />
        {fresh.loading && !featured.length ? <Skeletons count={6} className="md:grid-cols-6" />
          : freshList.length ? <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] md:gap-4">{freshList.map((p, i) => <li key={p.id} className={i >= 4 ? 'max-md:hidden' : undefined}><ProductCard product={p} eager={i < 2} live={!!p.shop && liveSlugs.has(p.shop.slug)} /></li>)}</ul>
          : <EmptyNote>{t('home.freshEmpty')}</EmptyNote>}
      </section>

      <RecentlyViewedRow />

      <section aria-label={t('home.meetMakers')} className="mx-auto max-w-[1240px] pb-2 pt-[26px] md:px-6 md:pb-6 md:pt-8">
        <div className="px-4 md:px-0"><HomeHeading title={t('home.meetMakers')} body={<span className="hidden md:inline">{t('home.meetBody')}</span>} link="/makers" linkText={t('home.allMakers')} /></div>
        {home.loading ? <div className="px-4 md:px-0"><Skeletons count={3} className="md:grid-cols-3" /></div> : makers.length
          ? <ScrollRow label={t('home.featuredMakers')} className="mx-0 md:grid md:grid-cols-[repeat(auto-fill,minmax(300px,1fr))] md:gap-5">{makers.map((s) => <li key={s.slug} className="w-[280px] shrink-0 snap-start md:w-auto">
              <MakerCard shop={s} live={liveSlugs.has(s.slug)} opensLabel={hoursBySlug.get(s.slug)?.opensLabel} products={byShop.get(s.slug) || []} />
            </li>)}</ScrollRow>
          : <div className="px-4 md:px-0"><EmptyNote>{t('home.makersSoon')}</EmptyNote></div>}
      </section>

      {newMakers.length > 0 && <section aria-label={t('home.newMakers')} className="mx-auto max-w-[1240px] px-4 pb-2 pt-[22px] md:px-6 md:pb-12 md:pt-6">
        <NewMakersRow shops={newMakers} />
      </section>}
    </>}

    <LovedByBuyers proof={home.data?.proof} />
    <SellBand photo={siteImage(images, 'home.sellerInvite')} />
    <NewsletterBand />
  </div>
}
