'use client'
import { useMemo, useRef, useState } from 'react'
import { CalendarDays, CalendarOff, Camera, ChevronRight, Clock3, Globe2, MapPin, MessageCircle, Package, ShieldCheck, Store, Truck } from 'lucide-react'
import { US_STATES, categoryLabel } from '@voxbazaar/shared'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Media, ProductCard, ProductGrid, ShopCard } from '../components/Cards'
import { Breadcrumbs, PageIntro } from '../components/Layout'
import { Async, EMPTY_CTA, EmptyState, ErrorState, LoadingGrid } from '../components/ui'
import { AskMaker, ReportLink } from './Product'
import { Stars, ReviewList, VerifiedBadge } from '../components/Reviews'
import { formatCents, processingLabel } from '../lib/format'
import { href, navigate, withQuery } from '../lib/router'
import { WordReveal } from '../motion/WordReveal'
import { FollowButton, RemindMeButton, useFollow } from '../features/follows'
import { DoorbellButton, LiveBadge, LiveViewer, useBoothLive } from '../features/live'
import { dayWhen } from '../lib/bazaarDays'

const STATES = US_STATES as Record<string, string>
const safeLink = (v: unknown) => { try { const u = new URL(String(v || '')); return ['http:', 'https:'].includes(u.protocol) ? u.href : null } catch { return null } }
const CATEGORY_LABEL: Record<string, string> = { 'home-living': 'Home & Living', 'kitchen-dining': 'Kitchen & Dining', 'jewelry-accessories': 'Jewelry & Accessories', 'art-decor': 'Art & Decor' }

/** The seller picks any brand color; darken it until white text on it meets WCAG AA (4.5:1). */
export function readableAccent(hex: string | null | undefined) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
  let [r, g, b] = m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : [27, 99, 224]
  const lum = () => [r, g, b].map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0)
  for (let i = 0; i < 20 && 1.05 / (lum() + 0.05) < 4.5; i++) [r, g, b] = [r, g, b].map((c) => Math.round(c * 0.9))
  return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')
}
/** UTC so server and browser render the same month (no hydration mismatch). */
const memberSince = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : null)

export function ShopPage({ slug, initial }: { slug: string; initial?: any }) {
  const res = useResource<any>(() => api.catalog.shop(slug), [slug], { initial })
  return <Async resource={res} errorTitle="This shop isn’t available">{(d: any) => <ShopView key={d.shop.id} {...d} />}</Async>
}

type Filter = { key: string; label: string; test: (p: any) => boolean }
const SORTS: [string, string, (a: any, b: any) => number][] = [
  ['newest', 'Newest', () => 0],
  ['price-asc', 'Price: low to high', (a, b) => a.fromPriceCents - b.fromPriceCents],
  ['price-desc', 'Price: high to low', (a, b) => b.fromPriceCents - a.fromPriceCents],
]

type BoothDay = { id: string; slug: string; name: string; startsAt: string; endsAt: string; timeZone: string; phase: string; status?: string }

/** The Bazaar Days where this maker has a booth (from GET /api/shops/:slug; published days that have not ended). */
function BoothBazaarDays({ shopName, days, accentTitle }: { shopName: string; days: BoothDay[]; accentTitle: string }) {
  const [note, setNote] = useState('')
  return <section id="bazaar-days" className="vb-shell mt-8 scroll-mt-32 md:mt-10" aria-labelledby="booth-days-title">
    <h2 id="booth-days-title" className={accentTitle}><WordReveal text="Find us at Bazaar Days" /></h2>
    <p className="m-0 mt-1 text-sm text-muted">{shopName} has a booth at {days.length === 1 ? 'this live market day' : 'these live market days'}.</p>
    <ul className="m-0 mt-4 grid list-none gap-3 p-0 md:grid-cols-2">
      {days.map((d) => <li key={d.id} className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 sm:flex-row sm:items-center" data-booth-day={d.slug}>
        <a href={href('/bazaar-days/' + d.slug)} className="flex min-w-0 flex-1 items-center gap-3 text-ink no-underline hover:text-vb-link">
          <CalendarDays size={20} aria-hidden="true" className="shrink-0 text-[var(--booth-accent)]" />
          <span className="min-w-0 flex-1"><b className="flex flex-wrap items-center gap-2 text-[15px]">{d.name}{d.phase === 'live' && <span className="rounded-full bg-live/10 px-2 py-0.5 text-[11px] font-bold uppercase tracking-[.08em] text-live-ink">Live now</span>}</b>
            <span className="block text-[14px] text-muted">{dayWhen(d)}</span></span>
          <ChevronRight size={17} aria-hidden="true" className="shrink-0 text-muted sm:hidden" />
        </a>
        {d.phase === 'upcoming' && <RemindMeButton day={d} onNote={setNote} className="vbx-btn-outline min-h-11 shrink-0" />}
      </li>)}
    </ul>
    <p role="status" className="m-0 mt-2 min-h-5 text-[14px] text-muted">{note}</p>
  </section>
}

function ShopView({ shop, products = [], reviews = [], bazaarDays = [] }: { shop: any; products?: any[]; reviews?: any[]; bazaarDays?: BoothDay[] }) {
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('newest')
  const contactRef = useRef<HTMLElement>(null)
  const follow = useFollow(shop.slug, shop.name)
  const live = useBoothLive(shop.slug)
  const [bellNote, setBellNote] = useState('')
  const accent = readableAccent(shop.brandColor)
  const site = safeLink(shop.website), insta = safeLink(shop.instagram)
  const s = shop.shipping || {}
  const since = memberSince(shop.createdAt)
  const featured = products.filter((p) => p.featured)

  // Collections come from what the shop actually lists. Seller-defined collections need API support (Capt §3A).
  const filters = useMemo<Filter[]>(() => {
    const cats = [...new Set(products.map((p) => p.category))].map((c) => ({ key: c, label: CATEGORY_LABEL[c] || c, test: (p: any) => p.category === c }))
    const extra: Filter[] = [
      { key: 'personalized', label: 'Personalized', test: (p) => !!p.personalization },
      { key: 'made-to-order', label: 'Made to order', test: (p) => p.tags?.includes('made-to-order') },
    ]
    return [{ key: 'all', label: 'All items', test: () => true }, ...cats, ...extra.filter((f) => products.some(f.test))]
  }, [products])
  const active = filters.find((f) => f.key === filter) || filters[0]
  const visible = useMemo(() => {
    const list = products.filter(active.test)
    return sort === 'newest' ? list : [...list].sort(SORTS.find(([k]) => k === sort)![2])
  }, [products, active, sort])

  const contact = () => { contactRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); setTimeout(() => contactRef.current?.querySelector<HTMLElement>('textarea, input')?.focus({ preventScroll: true }), 400) }
  const sectionNav = [['shop', 'Shop'], ...(bazaarDays.length ? [['bazaar-days', 'Bazaar Days']] : []), ['about', 'About the Maker'], ['policies', 'Policies'], ['reviews', `Reviews${shop.ratingCount ? ` (${shop.ratingCount})` : ''}`]]
  const sectionTitle = 'm-0 font-display text-[24px] leading-tight md:text-[28px]'
  const kicker = 'm-0 mb-2 text-[11px] font-bold uppercase tracking-[.13em]'

  return <div className="pb-16" style={{ ['--booth-accent' as string]: accent }}>
    <div className="vb-shell pt-4 md:pt-6">
      <Breadcrumbs items={[{ name: 'Meet the Makers', path: '/makers' }, { name: shop.name }]} />

      {/* Branded hero */}
      <div className="relative -mx-4 overflow-hidden bg-photo sm:mx-0 sm:rounded-2xl">
        <div className="aspect-[16/7] sm:aspect-[3/1] lg:aspect-[4/1]"><Media src={shop.cover} alt={`${shop.name} studio`} eager className="size-full" /></div>
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1.5 bg-[var(--booth-accent)]" />
      </div>

      <div className="grid gap-x-6 gap-y-4 md:grid-cols-[auto_minmax(0,1fr)] lg:grid-cols-[auto_minmax(0,1fr)_auto] lg:items-end">
        <div className="relative -mt-10 ml-1 size-20 shrink-0 overflow-hidden rounded-2xl border-4 border-surface bg-surface shadow-[0_6px_20px_rgba(16,36,72,.14)] md:-mt-14 md:ml-6 md:size-28">
          <Media src={shop.logo} alt={`${shop.name} logo`} eager className="size-full" fallback={<span aria-hidden="true" className="grid size-full place-items-center bg-[var(--booth-accent)] font-display text-3xl font-semibold text-white">{shop.name[0]}</span>} />
        </div>
        <div className="min-w-0 md:pt-4">
          <p className={kicker + ' flex items-center gap-1.5 text-[var(--booth-accent)]'}><Store size={13} aria-hidden="true" /> {shop.founding ? 'Founding Maker' : 'Independent maker'}{live.live && <a href="#live" className="ml-1 no-underline"><LiveBadge /></a>}</p>
          <h1 className="m-0 font-display text-[30px] font-semibold leading-[1.1] tracking-[-.02em] [text-wrap:balance] md:text-[40px]"><WordReveal text={shop.name} /></h1>
          {shop.tagline && <p className="m-0 mt-2 max-w-[44rem] text-[16px] leading-relaxed text-ink-soft">{shop.tagline}</p>}
          <ul className="m-0 mt-3 flex list-none flex-wrap items-center gap-x-4 gap-y-2 p-0 text-[13px] text-muted [&_.vb-stars]:m-0">
            {shop.verified && <li><VerifiedBadge /></li>}
            {shop.ratingCount > 0 && <li><a href="#reviews" className="no-underline"><Stars value={shop.ratingAvg} count={shop.ratingCount} size={13} /></a></li>}
            <li className="flex items-center gap-1"><MapPin size={14} aria-hidden="true" /> {shop.city}, {shop.stateName || STATES[shop.state] || shop.state}</li>
            {shop.closedToday ? <li className="flex items-center gap-1" data-booth-hours>
              <Clock3 size={14} aria-hidden="true" />Closed today{shop.closedToday.note ? ` (${shop.closedToday.note})` : ''} · back {shop.closedToday.backOn}</li>
            : shop.hoursToday != null && <li className={'flex items-center gap-1 ' + (shop.openNow ? 'font-semibold text-live-ink' : '')} data-booth-hours>
              <Clock3 size={14} aria-hidden="true" />{shop.openNow ? <>Open now · {shop.hoursToday}</> : <>Closed now · {shop.opensNext ? `opens ${shop.opensNext}` : `today ${shop.hoursToday}`}</>}</li>}
            {shop.nextClosure && !shop.closedToday && <li className="flex items-center gap-1" data-booth-closure><CalendarOff size={14} aria-hidden="true" />Closed {shop.nextClosure.label}{shop.nextClosure.note ? ` (${shop.nextClosure.note})` : ''}</li>}
            {shop.category && <li>{categoryLabel(shop.category)}</li>}
            <li>{products.length} {products.length === 1 ? 'item' : 'items'}</li>
            {follow.followersLabel && <li>{follow.followersLabel}</li>}
            {since && <li>On VoxBooths since {since}</li>}
          </ul>
        </div>
        <div className="flex flex-wrap gap-2 md:col-span-2 lg:col-span-1 lg:justify-end lg:pb-1">
          <button type="button" onClick={contact} className="vbx-btn flex-1 border-[var(--booth-accent)] bg-[var(--booth-accent)] hover:border-[var(--booth-accent)] hover:bg-[var(--booth-accent)] hover:brightness-110 sm:flex-none"><MessageCircle size={17} aria-hidden="true" /> Message the maker</button>
          <FollowButton follow={follow} className="flex-1 sm:flex-none" />
          {live.enabled && !live.live && <DoorbellButton shopSlug={shop.slug} shopName={shop.name} onNote={setBellNote} className="flex-1 sm:flex-none" />}
          {site && <a className="vbx-btn-outline min-h-12" href={site} target="_blank" rel="noopener noreferrer"><Globe2 size={16} aria-hidden="true" /> Website</a>}
          {insta && <a className="vbx-btn-outline min-h-12" href={insta} target="_blank" rel="noopener noreferrer"><Camera size={16} aria-hidden="true" /> Instagram</a>}
        </div>
        <p role="status" className="m-0 text-[14px] text-ink-soft empty:hidden md:col-span-2 lg:col-span-3 lg:text-right">{bellNote || follow.note}</p>
      </div>

      <nav aria-label="Booth sections" className="mt-6 border-b border-line md:mt-8">
        <ul className="scroll-row m-0 flex list-none gap-6 p-0">
          {sectionNav.map(([id, label]) => <li key={id} className="shrink-0"><a href={'#' + id} className="flex min-h-12 items-center whitespace-nowrap border-b-2 border-transparent text-[14px] font-semibold text-ink-soft no-underline hover:border-[var(--booth-accent)] hover:text-ink">{label}</a></li>)}
        </ul>
      </nav>
    </div>

    {live.live && <div id="live" className="vb-shell mt-8 scroll-mt-24"><LiveViewer shopSlug={shop.slug} shopName={shop.name} session={live.live} /></div>}

    {bazaarDays.length > 0 && <BoothBazaarDays shopName={shop.name} days={bazaarDays} accentTitle={sectionTitle} />}

    {featured.length > 0 && <section className="vb-shell mt-10" aria-labelledby="featured-title">
      <h2 id="featured-title" className={sectionTitle}><WordReveal text="Featured" /></h2>
      <ProductGrid className="mt-5 md:grid-cols-4">{featured.slice(0, 4).map((p) => <li key={p.id}><ProductCard product={p} showShop={false} /></li>)}</ProductGrid>
    </section>}

    {/* Catalog */}
    <section id="shop" className="vb-shell mt-8 scroll-mt-32 md:mt-10" aria-labelledby="shop-title">
      <div className="lg:grid lg:grid-cols-[208px_minmax(0,1fr)] lg:gap-10">
        <div>
          <h2 id="shop-title" className={sectionTitle}><WordReveal text={`Shop ${shop.name}`} /></h2>
          <p className="m-0 mb-4 mt-1 text-sm text-muted lg:mb-5">Browse by what this maker lists.</p>
          <ul aria-label="Collections" className="scroll-row m-0 -mx-4 flex list-none gap-2 px-4 pb-1 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:px-0">
            {filters.map((f) => { const n = products.filter(f.test).length, on = f.key === active.key
              return <li key={f.key} className="shrink-0"><button type="button" aria-pressed={on} onClick={() => setFilter(f.key)}
                className={'btn-reset flex min-h-11 items-center justify-between gap-3 whitespace-nowrap rounded-full border px-4 text-sm font-semibold lg:w-full lg:rounded-lg lg:border-0 lg:px-3 lg:text-left ' + (on ? 'border-[var(--booth-accent)] bg-[var(--booth-accent)] text-white lg:bg-vb-wash lg:text-ink lg:shadow-[inset_3px_0_0_var(--booth-accent)]' : 'border-outline bg-surface text-ink hover:text-vb-link lg:bg-transparent')}>
                <span>{f.label}</span><span className={'text-xs font-medium ' + (on ? 'opacity-90 lg:text-muted' : 'text-muted')}>{n}</span></button></li> })}
          </ul>
        </div>
        <div className="mt-5 min-w-0 lg:mt-0">
          <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
            <span aria-live="polite" className="text-sm text-muted">{visible.length} {visible.length === 1 ? 'item' : 'items'}{active.key !== 'all' ? ` in ${active.label}` : ''}</span>
            <label className="flex items-center gap-2 text-sm text-muted"><span className="max-sm:sr-only">Sort by</span>
              <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort booth items" className="min-h-11 rounded-lg border border-outline bg-surface px-2.5 text-sm font-medium text-ink">
                {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </div>
          {visible.length
            ? <ProductGrid className="mt-5 lg:grid-cols-3 xl:grid-cols-4">{visible.map((p, i) => <li key={p.id}><ProductCard product={p} showShop={false} eager={i < 2} /></li>)}</ProductGrid>
            : <div className="mt-5 flex items-center gap-3 rounded-2xl border border-line bg-surface p-6 text-muted"><Package size={20} aria-hidden="true" /> {products.length ? 'No items in this collection yet.' : `${shop.name} hasn’t listed any items yet.`}</div>}
        </div>
      </div>
    </section>

    {/* About the Maker + contact */}
    <section id="about" className="mt-14 scroll-mt-32 border-y border-line bg-surface py-10 md:py-14" aria-labelledby="about-title">
      <div className="vb-shell grid gap-8 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:gap-14">
        <div className="min-w-0">
          <p className={kicker + ' text-[var(--booth-accent)]'}>Behind the brand</p>
          <h2 id="about-title" className={sectionTitle}><WordReveal text="About the Maker" /></h2>
          <p className="m-0 mt-4 max-w-[40rem] whitespace-pre-line text-[16px] leading-relaxed text-ink-soft">{shop.story || `${shop.name} is an independent maker in ${shop.city}, ${shop.stateName || shop.state}. Use “Message the maker” to ask about their work.`}</p>
          <dl className="m-0 mt-6 grid max-w-[40rem] grid-cols-1 gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
            <div><dt className="font-semibold text-ink">Based in</dt><dd className="m-0 text-muted">{shop.city}, {shop.stateName || shop.state}</dd></div>
            {shop.category && <div><dt className="font-semibold text-ink">Makes</dt><dd className="m-0 text-muted">{categoryLabel(shop.category)}</dd></div>}
            {since && <div><dt className="font-semibold text-ink">On VoxBooths since</dt><dd className="m-0 text-muted">{since}</dd></div>}
            {(site || insta) && <div><dt className="font-semibold text-ink">Find them online</dt><dd className="m-0 flex flex-wrap gap-x-3">
              {site && <a className="inline-flex min-h-6 items-center font-semibold text-vb-link underline" href={site} target="_blank" rel="noopener noreferrer">Website</a>}
              {insta && <a className="inline-flex min-h-6 items-center font-semibold text-vb-link underline" href={insta} target="_blank" rel="noopener noreferrer">Instagram</a>}
            </dd></div>}
          </dl>
          <p className="m-0 mt-6 flex max-w-[40rem] items-start gap-2 text-[13px] leading-relaxed text-muted"><MapPin size={15} aria-hidden="true" className="mt-0.5 shrink-0" /> Location is shown at city level to protect home-based makers. VoxBooths never shows a seller’s home address.</p>
        </div>
        <div id="contact" className="min-w-0 scroll-mt-32"><AskMaker ref={contactRef} shop={shop} /></div>
      </div>
    </section>

    {/* Policies */}
    <section id="policies" className="vb-shell mt-12 scroll-mt-32" aria-labelledby="policies-title">
      <p className={kicker + ' text-[var(--booth-accent)]'}>Order with confidence</p>
      <h2 id="policies-title" className={sectionTitle}><WordReveal text="Shop policies" /></h2>
      <ul className="m-0 mt-6 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-4">
        {[
          [Clock3, 'Processing time', `Ready to ship in ${processingLabel(s.processingDays)}. Made-to-order items may take longer; each listing shows its own time.`],
          [Truck, 'Shipping', s.flatRateCents === 0 ? `Free shipping on every order from ${shop.city}, ${shop.state}.` : `${formatCents(s.flatRateCents)} per order from ${shop.city}, ${shop.state}${s.freeOverCents != null ? `, free on orders over ${formatCents(s.freeOverCents)}` : ''}.`],
          [MapPin, 'Local pickup', s.pickup ? `Free pickup in ${shop.city}. The maker messages you a time and place.` : 'Not offered by this maker.'],
          [Package, 'Returns', shop.policies?.returns || 'See each listing for return details.'],
        ].map(([Icon, title, body]: any) => <li key={title} className="rounded-2xl border border-line bg-surface p-5">
          <Icon size={20} aria-hidden="true" className="text-[var(--booth-accent)]" />
          <h3 className="m-0 mt-3 text-[15px] font-semibold tracking-normal text-ink">{title}</h3>
          <p className="m-0 mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
        </li>)}
      </ul>
      <p className="m-0 mt-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        <ShieldCheck size={16} aria-hidden="true" className="text-vb-blue-text" /> Every purchase is covered by the <a className="inline-flex min-h-6 items-center font-semibold text-vb-link underline" href={href('/help/buyer-promise')}>VoxBooths Buyer Promise</a>.
      </p>
    </section>

    {/* Reviews */}
    <section id="reviews" className="vb-shell mt-12 scroll-mt-32" aria-labelledby="reviews-title">
      <p className={kicker + ' text-[var(--booth-accent)]'}>Verified purchases</p>
      <h2 id="reviews-title" className={sectionTitle}>Reviews{shop.ratingCount ? ` (${shop.ratingCount})` : ''}</h2>
      {shop.ratingCount > 0 && <div className="mt-3 flex items-center gap-2 [&_.vb-stars]:m-0"><Stars value={shop.ratingAvg} size={18} /><span className="text-sm text-muted">Only buyers who received their order can leave a review.</span></div>}
      <div className="mt-4"><ReviewList reviews={reviews} showProduct empty={`${shop.name} is new on VoxBooths. Reviews appear after buyers receive their orders.`} /></div>
      <p className="m-0 mt-6 text-sm text-muted"><ReportLink targetType="shop" targetId={shop.id} /></p>
    </section>
  </div>
}

export function Makers({ params }: { params: URLSearchParams }) {
  const state = params.get('state') || ''
  const res = useResource<any[]>(() => api.catalog.shops({ state }), [state])
  return <div className="vb-container vb-page">
    <PageIntro eyebrow="Meet the Makers" title="Every maker has a story." description="Meet the people behind the products and discover the creativity behind every shop." />
    <div className="vb-results-line"><span>{res.data ? `${res.data.length} independent shops` : ' '}</span>
      <label>State <select value={state} onChange={(e) => navigate(withQuery('/makers', { state: e.target.value }), { replace: true })}><option value="">All states</option>{Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label></div>
    {res.loading ? <LoadingGrid count={6} /> : res.error ? <ErrorState error={res.error} onRetry={res.reload} /> : res.data?.length ? <div className="vb-booth-grid">{res.data.map((s, i) => <ShopCard key={s.id} shop={s} eager={i < 3} />)}</div>
      : <EmptyState icon={Store} title="No makers here yet" body="Try another state, or open the first shop in this area." action={<a className="vb-button" href={href('/sell')}>Open Your Shop</a>} />}
  </div>
}

/** Shop Local Makers with no shops in the chosen state: sellers can open the first one, buyers can Shop All. */
/** The Northern Virginia pilot, as promised on the homepage's seller band and the Sell page's Founding Makers section. */
export const PILOT_STATE = 'VA'

export function NoLocalMakers({ state, compact = false }: { state: string; compact?: boolean }) {
  // The pilot state never says "No makers in Virginia yet" next to a promised pilot: it explains the pilot and links to the
  // Founding Makers offer (live-site review, Dec 2).
  if (state === PILOT_STATE) return <EmptyState compact={compact} icon={Store} title="Our pilot starts in Northern Virginia"
    body="Founding Makers here get free setup, a Founding Maker badge and featured placement at launch. Make something yourself? Open your shop, or Shop All handmade goods from makers in other states."
    cta={{ ...EMPTY_CTA.openYourShop, href: '/sell#founding' }} secondary={EMPTY_CTA.shopAll} />
  return <EmptyState compact={compact} icon={Store} title={`No makers in ${STATES[state] || state} yet`}
    body="Make something yourself? Open the first shop here. Or Shop All handmade goods from makers in other states."
    cta={EMPTY_CTA.openYourShop} secondary={EMPTY_CTA.shopAll} />
}

export function Local({ params }: { params: URLSearchParams }) {
  const state = params.get('state') || 'VA'
  const shops = useResource<any[]>(() => api.catalog.shops({ state }), [state])
  const products = useResource<{ items: any[] }>(() => api.catalog.products({ state, limit: 8 }), [state])
  return <div className="vb-container vb-page">
    <PageIntro eyebrow="Shop Local Makers" title={`Handmade in ${STATES[state]}`} description="Discover independent businesses in your state. Order online, or pick up in person where the maker offers local pickup.">
      <label className="vb-local-sentence"><MapPin size={18} /> Showing makers in
        <select value={state} onChange={(e) => navigate('/local?state=' + e.target.value, { replace: true })} aria-label="Choose a state">{Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>
      </label>
    </PageIntro>
    <section className="vb-section"><h2 className="vb-subhead">Shops in {STATES[state]}</h2>
      {shops.loading ? <LoadingGrid count={3} /> : shops.error ? <ErrorState error={shops.error} onRetry={shops.reload} /> : shops.data?.length ? <div className="vb-booth-grid">{shops.data.map((s, i) => <ShopCard key={s.id} shop={s} eager={i < 3} />)}</div>
        : <NoLocalMakers state={state} />}
    </section>
    {products.loading ? <LoadingGrid count={3} /> : products.error ? <ErrorState error={products.error} onRetry={products.reload} /> : (products.data?.items?.length ?? 0) > 0 && <section className="vb-section"><h2 className="vb-subhead">Made in {STATES[state]}</h2><div className="vb-product-grid">{products.data!.items.map((p) => <ProductCard key={p.id} product={p} />)}</div>
      <p><a className="vb-text-link" href={href('/products?state=' + state)}>See all items from {STATES[state]}</a></p></section>}
  </div>
}
