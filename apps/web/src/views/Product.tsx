'use client'
import { forwardRef, useEffect, useRef, useState, type FormEvent } from 'react'
import { BadgeCheck, Bookmark, Check, CheckCircle2, Clock3, Flag, MapPin, MessageCircle, Minus, PenLine, Plus, ShieldCheck, ShoppingBag, Truck, X, ZoomIn } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Breadcrumbs, SectionHeading } from '../components/Layout'
import { Media, ProductCard, ProductGrid } from '../components/Cards'
import { Async, FieldError, FormAlert } from '../components/ui'
import { useCart } from '../state/cart'
import { useSaved } from '../state/saved'
import { useRecent } from '../state/recent'
import { useBagDrawer } from '../components/BagDrawer'
import { RecentlyViewed } from '../components/RecentlyViewed'
import { useSession } from '../state/session'
import { arrivalWindow, formatCents, processingLabel } from '../lib/format'
import { href } from '../lib/router'
import { shippingNote } from '../lib/shipping'
import { Stars, ReviewList, VerifiedBadge } from '../components/Reviews'
import { flipRtl, useDir, useIntlLocale, useLocale, useT, type MessageKey } from '../i18n'

type MediaItem = { type: 'image' | 'video'; src: string }

export function ProductPage({ slug, initial }: { slug: string; initial?: any }) {
  const t = useT()
  const res = useResource<any>(() => api.catalog.product(slug), [slug], { initial })
  return <div className="vb-shell pb-16 pt-4 md:pt-6"><Async resource={res} skeleton="detail" errorTitle={t('product.unavailable')}>{(d: any) => <ProductView key={d.product.id} {...d} />}</Async></div>
}

/** Swipe gallery below `lg`; thumbnail rail + main image with zoom from `lg` up. */
function Gallery({ media, title }: { media: MediaItem[]; title: string }) {
  const t = useT(), rtl = useDir() === 'rtl'
  const [index, setIndex] = useState(0)
  const [zoom, setZoom] = useState(false)
  const track = useRef<HTMLDivElement>(null)
  // Right to left, the scroll position counts down from 0, so slide i is at -i × width.
  const goTo = (i: number) => { setIndex(i); track.current?.scrollTo({ left: (rtl ? -i : i) * track.current.clientWidth, behavior: 'smooth' }) }
  useEffect(() => {
    if (!zoom) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoom(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [zoom])
  const slide = (m: MediaItem, i: number, eager: boolean) => m.type === 'video'
    ? <video className="size-full bg-black object-contain" src={m.src} controls playsInline preload="metadata" aria-label={t('product.video', { title })} />
    : <Media className="size-full" src={m.src} alt={i === 0 ? title : t('product.photoN', { title, n: i + 1 })} eager={eager} />
  const current = media[index] || media[0]
  return <div className="min-w-0 lg:sticky lg:top-[132px] lg:self-start">
    {/* Phones and tablets */}
    <div className="relative lg:hidden">
      <div ref={track} onScroll={(e) => setIndex(Math.round(Math.abs(e.currentTarget.scrollLeft) / e.currentTarget.clientWidth))}
        className="scroll-row -mx-4 flex snap-x snap-mandatory sm:mx-0 sm:overflow-hidden sm:rounded-2xl md:mx-auto md:max-w-[640px]" aria-label={t('product.photos')}>
        {(media.length ? media : [{ type: 'image', src: '' } as MediaItem]).map((m, i) => <div key={i} data-vt-photo={i === 0 ? '' : undefined} className="aspect-square w-full shrink-0 snap-center bg-photo">{slide(m, i, i === 0)}</div>)}
      </div>
      {media.length > 1 && <>
        <span className="absolute end-3 top-3 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white md:end-[calc(50%-308px)]"><bdi dir="ltr">{index + 1} / {media.length}</bdi></span>
        <div className="mt-2 flex justify-center gap-0.5">{media.map((_, i) => <button key={i} type="button" onClick={() => goTo(i)} aria-label={t(media[i].type === 'video' ? 'product.showVideo' : 'product.showImage', { n: i + 1 })} aria-current={i === index}
          className="btn-reset grid size-6 place-items-center"><span className={'block size-2 rounded-full ' + (i === index ? 'bg-ink' : 'bg-[light-dark(#B9C3CF,#454A52)]')} /></button>)}</div>
      </>}
    </div>
    {/* Desktop */}
    <div className={'hidden gap-3 lg:grid ' + (media.length > 1 ? 'grid-cols-[64px_minmax(0,1fr)]' : '')}>
      {media.length > 1 && <div className="flex flex-col gap-2">{media.map((m, i) => <button key={i} type="button" onClick={() => setIndex(i)} aria-label={t(m.type === 'video' ? 'product.showVideo' : 'product.showImage', { n: i + 1 })} aria-pressed={i === index}
        className={'btn-reset size-16 overflow-hidden rounded-lg border-2 bg-photo ' + (i === index ? 'border-ink' : 'border-transparent hover:border-outline')}>
        {m.type === 'video' ? <span className="grid size-full place-items-center bg-ink text-[11px] font-bold text-white">{t('product.videoTag')}</span> : <Media src={m.src} alt="" eager className="size-full" />}
      </button>)}</div>}
      {/* data-vt-photo: where a product card's photo lands in the page transition (src/motion/pageTransition.ts). */}
      <div data-vt-photo="" className="relative aspect-square overflow-hidden rounded-2xl bg-photo">
        {slide(current || { type: 'image', src: '' }, index, true)}
        {current?.type === 'image' && current.src && <button type="button" onClick={() => setZoom(true)} aria-label={t('product.zoom')} className="btn-reset absolute bottom-3 end-3 grid size-11 place-items-center rounded-full bg-surface/95 text-ink shadow-sm hover:text-vb-link"><ZoomIn size={19} /></button>}
      </div>
    </div>
    {zoom && current?.type === 'image' && <div role="dialog" aria-modal="true" aria-label={t('product.enlarged', { title })} className="fixed inset-0 z-50 grid place-items-center bg-[#0B1730]/90 p-4" onClick={() => setZoom(false)}>
      <img src={current.src} alt={title} className="max-h-[90vh] max-w-full rounded-lg object-contain" />
      <button type="button" autoFocus onClick={() => setZoom(false)} aria-label={t('product.closeEnlarged')} className="btn-reset absolute end-4 top-4 grid size-11 place-items-center rounded-full bg-surface text-ink"><X size={22} /></button>
    </div>}
  </div>
}

function ProductView({ product: p, shop, more = [], similar = [], reviews = [] }: { product: any; shop: any; more?: any[]; similar?: any[]; reviews?: any[] }) {
  const t = useT(), lang = useLocale(), locale = useIntlLocale()
  const cart = useCart(), saved = useSaved()
  const [variant, setVariant] = useState<string | null>((p.variants?.options.find((o: any) => o.stock !== 0) || p.variants?.options[0])?.label || null)
  const [pers, setPers] = useState('')
  const [qty, setQty] = useState(1)
  const [error, setError] = useState('')
  const [added, setAdded] = useState(false)
  const drawer = useBagDrawer(), recent = useRecent()
  // This page counts as viewed (Recently viewed on the home page, other product pages and the empty bag).
  useEffect(() => { recent.record(p.slug) }, [p.slug]) // eslint-disable-line react-hooks/exhaustive-deps
  // The Add to bag button shows a tick for a moment after each add (the header bag bumps at the same time).
  const [justAdded, setJustAdded] = useState(0)
  useEffect(() => { if (!justAdded) return; const timer = setTimeout(() => setJustAdded(0), 1400); return () => clearTimeout(timer) }, [justAdded])
  const [arrival, setArrival] = useState('')
  const askRef = useRef<HTMLElement>(null)
  const [askPrefill, setAskPrefill] = useState('')

  const option = p.variants?.options.find((o: any) => o.label === variant)
  const unit: number = option?.priceCents ?? p.salePriceCents ?? p.priceCents
  const available: number | null = option && option.stock != null ? option.stock : p.stock
  const soldOut = available === 0
  const maxQty = available == null ? 10 : Math.max(1, Math.min(10, available))
  const proc: number[] = p.processingDays || shop.shipping.processingDays
  const madeToOrder = p.tags.includes('made-to-order')
  const media: MediaItem[] = [...p.images.map((src: string) => ({ type: 'image' as const, src })), ...(p.videoUrl ? [{ type: 'video' as const, src: p.videoUrl }] : [])]
  // Dates depend on the viewer's clock and time zone, so they are computed after hydration.
  useEffect(() => { setArrival(arrivalWindow(proc, undefined, locale)) }, [proc[0], proc[1], locale])

  const add = () => {
    setError('')
    if (p.personalization?.required && !pers.trim()) { document.getElementById('personalization')?.focus(); return setError(t('product.needPersonalization')) }
    cart.add({ productId: p.id, slug: p.slug, variant, personalization: pers.trim() || null, quantity: qty })
    setAdded(true)
    setJustAdded((n) => n + 1)
    drawer.show({ slug: p.slug, title: p.title, image: p.images?.[0], option: variant ? `${p.variants.name}: ${variant}` : null, quantity: qty, unitCents: unit })
  }
  const askCustom = () => { setAskPrefill(t('product.customPrefill', { title: p.title })); askRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }
  const quiet = 'btn-reset inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-vb-link hover:underline'

  return <>
    <Breadcrumbs items={[{ name: t('nav.shopAll'), path: '/products' }, { name: shop.name, path: '/shop/' + shop.slug }, { name: p.title }]} />
    <div className="grid gap-6 md:gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,.9fr)] lg:gap-12 xl:gap-16">
      <Gallery media={media} title={p.title} />

      <div className="min-w-0">
        <a className="group inline-flex items-center gap-3 no-underline" href={href('/shop/' + shop.slug)}>
          <Media src={shop.logo} alt="" className="size-10 shrink-0 rounded-full" fallback={<span aria-hidden="true" className="grid size-full place-items-center bg-vb-wash font-bold text-vb-link">{shop.name[0]}</span>} />
          <span><b className="block text-[15px] text-ink group-hover:text-vb-link group-hover:underline"><bdi>{shop.name}</bdi></b><small className="flex items-center gap-1 text-xs text-muted"><MapPin size={12} aria-hidden="true" /> <bdi>{shop.city}, {shop.state}</bdi>{shop.founding ? ` · ${t('card.founding')}` : ''}</small></span>
        </a>
        <div className="mt-2 flex flex-wrap items-center gap-3 [&_.vb-stars]:m-0">{shop.verified && <VerifiedBadge />}{shop.ratingCount > 0 && <span className="text-xs text-muted">{t('product.shopRating')} <Stars value={shop.ratingAvg} count={shop.ratingCount} size={12} /></span>}</div>

        <h1 className="m-0 mt-4 font-display text-[26px] font-semibold leading-[1.15] tracking-[-.02em] [text-wrap:balance] md:text-[32px]" dir="auto">{p.title}</h1>
        {p.ratingCount > 0 && <a className="mt-2 inline-flex min-h-6 no-underline [&_.vb-stars]:m-0" href="#reviews"><Stars value={p.ratingAvg} count={p.ratingCount} /></a>}
        <p className="m-0 mt-3 flex flex-wrap items-baseline gap-x-2 text-[26px] font-bold text-ink">
          {formatCents(unit * qty)}
          {qty > 1 && <small className="text-sm font-medium text-muted">{t('product.each', { price: formatCents(unit) })}</small>}
          {p.salePriceCents != null && !p.hasPriceRange && <s className="text-base font-medium text-muted">{formatCents(p.priceCents)}</s>}
        </p>
        {shippingNote(p, shop, lang) && <p className="m-0 mt-1.5 text-sm font-semibold text-muted">{shippingNote(p, shop, lang)}</p>}
        <ul className="m-0 mt-3 flex list-none flex-wrap gap-2 p-0 text-xs font-semibold">
          <li className="rounded-full bg-vb-wash px-2.5 py-1 text-chip-deep">{t(p.tags.includes('vintage') ? 'card.vintage' : 'card.handmade')}</li>
          {madeToOrder && <li className="rounded-full bg-vb-wash px-2.5 py-1 text-chip-deep">{t('card.madeToOrder')}</li>}
          {p.personalization && <li className="rounded-full bg-vb-wash px-2.5 py-1 text-chip-deep">{t('card.personalizable')}</li>}
          {soldOut ? <li className="rounded-full bg-warn-wash px-2.5 py-1 text-warn">{t('card.soldOut')}</li> : available != null && available <= 3 && <li className="rounded-full bg-warn-wash px-2.5 py-1 text-warn">{t('card.onlyLeft', { count: available })}</li>}
        </ul>

        {p.variants && <fieldset className="m-0 mt-6 border-0 p-0">
          <legend className="mb-2 p-0 text-sm text-muted"><bdi>{p.variants.name}</bdi>: <b className="text-ink"><bdi>{variant}</bdi></b></legend>
          <div className="flex flex-wrap gap-2">{p.variants.options.map((o: any) => <button key={o.label} type="button" aria-pressed={variant === o.label} onClick={() => { setVariant(o.label); setQty(1) }}
            className={'vbx-chip ' + (o.stock === 0 ? 'text-muted line-through decoration-1' : '')}>{o.label}{o.priceCents ? ` · ${formatCents(o.priceCents)}` : ''}{o.stock === 0 && <span className="vb-sr-only">{t('product.soldOutSr')}</span>}</button>)}</div>
        </fieldset>}

        {p.personalization && <div className="mt-6">
          <label htmlFor="personalization" className="block text-sm font-semibold text-ink">{t('product.personalization')} <span className="font-normal text-muted">{t(p.personalization.required ? 'product.required' : 'product.optional')}</span></label>
          <p id="pers-help" className="m-0 mt-1 text-[13px] leading-relaxed text-muted"><bdi>{p.personalization.label}</bdi>. {t('product.persHelp')}</p>
          <div className="mt-2 flex min-h-12 items-center rounded-xl border border-outline bg-surface pe-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue">
            <input id="personalization" maxLength={p.personalization.maxLength} value={pers} onChange={(e) => { setPers(e.target.value); setError('') }} aria-describedby="pers-help pers-count" aria-required={p.personalization.required || undefined}
              className="h-12 min-w-0 flex-1 rounded-xl border-0 bg-transparent px-3.5 text-[16px] text-ink outline-none" />
            <span id="pers-count" className="text-xs tabular-nums text-muted">{pers.length}/{p.personalization.maxLength}</span>
          </div>
        </div>}

        <div className="mt-6 flex gap-3">
          <div className="inline-flex h-12 shrink-0 items-center rounded-xl border border-outline bg-surface" role="group" aria-label={t('product.quantity')}>
            <button type="button" className="btn-reset grid h-full w-11 place-items-center rounded-s-xl hover:bg-hover disabled:opacity-40" onClick={() => setQty(Math.max(1, qty - 1))} disabled={qty <= 1} aria-label={t('product.decrease')}><Minus size={16} /></button>
            <span className="w-8 text-center text-[15px] font-semibold tabular-nums" aria-live="polite">{qty}</span>
            <button type="button" className="btn-reset grid h-full w-11 place-items-center rounded-e-xl hover:bg-hover disabled:opacity-40" onClick={() => setQty(Math.min(maxQty, qty + 1))} disabled={qty >= maxQty} aria-label={t('product.increase')}><Plus size={16} /></button>
          </div>
          <button className="vbx-btn flex-1" type="button" onClick={add} disabled={soldOut}>{justAdded ? <span key={justAdded} className="vb-pop inline-flex items-center gap-2"><Check size={18} aria-hidden="true" /> {t('product.addedShort')}</span> : <><ShoppingBag size={18} aria-hidden="true" /> {t(soldOut ? 'card.soldOut' : 'product.addToBag')}</>}</button>
        </div>
        {error && <p className="vb-field-error mt-2" role="alert">{error}</p>}
        {added && <p className="m-0 mt-3 flex flex-wrap items-center gap-x-2 rounded-xl bg-success-wash px-3.5 py-3 text-sm text-success" role="status"><CheckCircle2 size={16} aria-hidden="true" /> {t('product.added')} <a className="font-semibold underline" href={href('/cart')}>{t('product.viewBag')}</a> · <a className="font-semibold underline" href={href('/products')}>{t('product.keepShopping')}</a></p>}
        <div className="mt-2 flex flex-wrap gap-x-6">
          <button type="button" className={quiet} onClick={() => saved.toggle(p.slug)} aria-pressed={saved.has(p.slug)}><Bookmark size={16} fill={saved.has(p.slug) ? 'currentColor' : 'none'} aria-hidden="true" /> {t(saved.has(p.slug) ? 'product.saved' : 'product.save')}</button>
          <button type="button" className={quiet} onClick={askCustom}><PenLine size={16} aria-hidden="true" /> {t('product.custom')}</button>
        </div>

        <ul className="m-0 mt-5 list-none divide-y divide-line rounded-2xl border border-line bg-surface p-0">
          {[
            [Clock3, t(madeToOrder ? 'product.mtoReadyIn' : 'product.readyIn', { time: processingLabel(proc, locale) }), !soldOut && arrival ? t('product.arrival', { date: arrival }) : null],
            [Truck, p.freeShipping ? t('ship.free') : t('product.shipsFromCity', { city: shop.city, state: shop.state }), `${shop.shipping.flatRateCents === 0 ? t('product.freeEvery') : `${t('product.perOrder', { price: formatCents(shop.shipping.flatRateCents) })}${shop.shipping.freeOverCents != null ? t('product.freeOver', { price: formatCents(shop.shipping.freeOverCents) }) : ''}`}${shop.shipping.pickup ? t('product.pickupIn', { city: shop.city }) : ''}`],
          ].map(([Icon, title, detail]: any) => <li key={title} className="flex gap-3 px-4 py-3.5"><Icon size={19} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" /><span><b className="block text-sm text-ink">{title}</b>{detail && <small className="block text-[13px] leading-relaxed text-muted">{detail}</small>}</span></li>)}
          <li className="flex gap-3 px-4 py-3.5"><ShieldCheck size={19} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" /><span><b className="block text-sm text-ink">{t('product.promise')}</b><small className="block text-[13px] leading-relaxed text-muted">{shop.policies?.returns && <><bdi>{shop.policies.returns}</bdi> </>}{t('product.promiseBody')} <a className="font-semibold text-vb-link underline" href={href('/help/buyer-promise')}>{t('common.learnMore')}</a></small></span></li>
        </ul>

        <section className="mt-8 border-t border-line pt-6" aria-labelledby="about-item">
          <h2 id="about-item" className="m-0 font-display text-[22px] leading-tight">{t('product.about')}</h2>
          <p className="m-0 mt-3 whitespace-pre-line text-[15px] leading-relaxed text-ink-soft" dir="auto">{p.description}</p>
          {(p.materials || p.dimensions) && <dl className="m-0 mt-5 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[auto_1fr]">
            {p.materials && <><dt className="font-semibold text-ink">{t('product.materials')}</dt><dd className="m-0 text-muted" dir="auto">{p.materials}</dd></>}
            {p.dimensions && <><dt className="font-semibold text-ink">{t('product.dimensions')}</dt><dd className="m-0 text-muted" dir="auto">{p.dimensions}</dd></>}
          </dl>}
        </section>
      </div>
    </div>

    <div className="mt-12 grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl border border-line bg-surface p-5 md:p-6" aria-labelledby="meet-maker">
        <p className="m-0 mb-3 text-[11px] font-bold uppercase tracking-[.13em] text-vb-blue-text">{t('product.meetMaker')}</p>
        <div className="flex items-center gap-3">
          <Media src={shop.logo} alt="" className="size-14 shrink-0 rounded-full" fallback={<span aria-hidden="true" className="grid size-full place-items-center bg-vb-wash text-lg font-bold text-vb-link">{shop.name[0]}</span>} />
          <div><h2 id="meet-maker" className="m-0 font-display text-[22px] leading-tight"><bdi>{shop.name}</bdi></h2><small className="text-[13px] text-muted"><bdi>{shop.city}, {shop.state}</bdi></small></div>
        </div>
        {shop.tagline && <p className="m-0 mt-3 text-[15px] font-semibold leading-snug text-ink" dir="auto">{shop.tagline}</p>}
        {shop.story && <p className="m-0 mt-4 text-[15px] leading-relaxed text-ink-soft" dir="auto">{shop.story}</p>}
        {more.length > 0 && <div className="mt-5">
          <p className="m-0 mb-2 text-[13px] font-semibold text-muted">{t('product.moreFromMaker')}</p>
          <ul className="m-0 grid list-none grid-cols-3 gap-2 p-0">
            {more.slice(0, 3).map((x: any) => <li key={x.id}>
              <a className="block no-underline" href={href('/product/' + x.slug)}>
                <Media src={x.images?.[0]} alt="" className="aspect-square w-full rounded-xl" />
                <small className="mt-1 block truncate text-[12px] text-ink" dir="auto">{x.title}</small>
              </a>
            </li>)}
          </ul>
        </div>}
        <a className="mt-4 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-vb-link no-underline hover:underline" href={href('/shop/' + shop.slug)}>{t('product.visitTheBooth')} <BadgeCheck size={16} aria-hidden="true" /></a>
      </section>
      <AskMaker ref={askRef} shop={shop} product={p} prefill={askPrefill} />
    </div>

    <p className="m-0 mt-4 text-sm"><ReportLink targetType="product" targetId={p.id} /></p>

    <section className="mt-12" id="reviews">
      <SectionHeading eyebrow={t('product.verifiedPurchases')} title={p.ratingCount ? t('product.reviewsN', { count: p.ratingCount }) : t('product.reviews')} />
      {p.ratingCount > 0 && <div className="vb-rating-summary"><strong>{Number(p.ratingAvg).toFixed(1)}</strong><Stars value={p.ratingAvg} label={false} size={18} /><small>{t('product.reviewRule')}</small></div>}
      <ReviewList reviews={reviews} empty={t('product.reviewsEmpty')} />
    </section>

    {more.length > 0 && <section className="mt-14"><SectionHeading title={t('product.moreFrom', { name: shop.name })} link={'/shop/' + shop.slug} linkText={t('card.visitBooth')} /><ProductGrid className="md:grid-cols-4">{more.map((x) => <li key={x.id}><ProductCard product={x} showShop={false} /></li>)}</ProductGrid></section>}
    {similar.length > 0 && <section className="mt-14"><SectionHeading title={t('product.alsoLike')} link="/products" linkText={t('nav.shopAll')} /><ProductGrid className="md:grid-cols-4">{similar.map((x) => <li key={x.id}><ProductCard product={x} /></li>)}</ProductGrid></section>}
    <RecentlyViewed exclude={p.slug} className="mt-14" />

    {/* Phones and tablets: buy bar stays in reach while reading. */}
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] shadow-[0_-6px_20px_rgba(16,36,72,.08)] lg:hidden">
      <div className="vb-shell flex items-center justify-between gap-3 py-2.5">
        <div className="min-w-0"><b className="block text-[17px] text-ink">{formatCents(unit)}</b><small className="block truncate text-xs text-muted">{soldOut ? t('card.soldOut') : variant ? <bdi>{p.variants.name}: {variant}</bdi> : t('product.readyShort', { time: processingLabel(proc, locale) })}</small></div>
        <button className="vbx-btn shrink-0" type="button" onClick={add} disabled={soldOut}>{justAdded ? <span key={justAdded} className="vb-pop inline-flex items-center gap-2"><Check size={17} aria-hidden="true" /> {t('product.addedShort')}</span> : <><ShoppingBag size={17} aria-hidden="true" /> {t(soldOut ? 'card.soldOut' : added ? 'product.addAnother' : 'product.addToBag')}</>}</button>
      </div>
    </div>
  </>
}

export const AskMaker = forwardRef<HTMLElement, { shop: any; product?: any; prefill?: string }>(function AskMaker({ shop, product, prefill = '' }, ref) {
  const t = useT()
  const { user } = useSession()
  const [body, setBody] = useState('')
  const [email, setEmail] = useState('')
  const [state, setState] = useState<{ busy: boolean; error: any; sent: boolean }>({ busy: false, error: null, sent: false })
  useEffect(() => { if (prefill) setBody(prefill) }, [prefill])
  const errs = fieldErrors(state.error)
  const send = async (e: FormEvent) => {
    e.preventDefault(); setState({ busy: true, error: null, sent: false })
    try { await api.messages.send({ shopId: shop.id, productId: product?.id || null, body, email }); setState({ busy: false, error: null, sent: true }); setBody('') }
    catch (error) { setState({ busy: false, error, sent: false }) }
  }
  const field = 'mt-1.5 w-full rounded-xl border border-outline bg-surface px-3.5 text-[16px] text-ink'
  return <section ref={ref} id="ask" className="rounded-2xl border border-line bg-surface p-5 md:p-6" aria-labelledby="ask-title">
    <p className="m-0 mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[.13em] text-vb-blue-text"><MessageCircle size={13} aria-hidden="true" /> {t('ask.eyebrow')}</p>
    <h2 id="ask-title" className="m-0 font-display text-[22px] leading-tight">{t('ask.title')}</h2>
    <p className="m-0 mt-2 text-[15px] leading-relaxed text-muted">{t.rich(user ? 'ask.body' : 'ask.bodyEmail', { name: <bdi>{shop.name}</bdi> })}</p>
    {state.sent ? <div className="mt-4"><FormAlert success={<>{t('ask.sent')} {user ? <a href={href('/account/messages')}>{t('ask.viewMessages')}</a> : t('ask.checkEmail')}</>} /></div> :
      <form onSubmit={send} className="mt-4 flex flex-col gap-4" noValidate>
        {!user && <label className="text-sm font-semibold text-ink">{t('ask.email')}<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" aria-invalid={!!errs.email} className={field + ' h-12'} /><FieldError message={errs.email} /></label>}
        <label className="text-sm font-semibold text-ink">{t('ask.message')}<textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} aria-invalid={!!errs.body} className={field + ' resize-y py-3'} /><FieldError message={errs.body} /></label>
        {state.error && !Object.keys(errs).length && <FormAlert error={state.error} />}
        <div><button className="vbx-btn-outline" type="submit" disabled={state.busy}>{t(state.busy ? 'ask.sending' : 'ask.send')}</button></div>
      </form>}
  </section>
})

// The value sent to the API stays the English reason (Marketplace Admin reads it); only the label is translated.
const REASONS: [string, MessageKey][] = [['Counterfeit or trademark issue', 'report.r.counterfeit'], ['Prohibited or unsafe item', 'report.r.prohibited'], ['Not handmade as described', 'report.r.notHandmade'], ['Food or regulated product', 'report.r.regulated'], ['Other', 'report.r.other']]
export function ReportLink({ targetType, targetId }: { targetType: string; targetId: string }) {
  const t = useT()
  const shop = targetType === 'shop'
  const [open, setOpen] = useState(false), [reason, setReason] = useState(''), [details, setDetails] = useState(''), [done, setDone] = useState(false), [error, setError] = useState<any>(null)
  const submit = async (e: FormEvent) => { e.preventDefault(); try { await api.reports.create({ targetType, targetId, reason, details }); setDone(true) } catch (err) { setError(err) } }
  if (done) return <span className="vb-muted-note" role="status">{t(shop ? 'report.thanksShop' : 'report.thanksProduct')}</span>
  if (!open) return <button type="button" className="vb-link-button inline-flex min-h-11 items-center gap-1.5" onClick={() => setOpen(true)}><Flag size={14} aria-hidden="true" /> {t(shop ? 'report.shop' : 'report.product')}</button>
  return <form className="vb-report-form" onSubmit={submit}>
    <label>{t('report.reason')}<select value={reason} onChange={(e) => setReason(e.target.value)} required><option value="">{t('report.choose')}</option>{REASONS.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
    <label>{t('report.details')}<input value={details} onChange={(e) => setDetails(e.target.value)} maxLength={500} /></label>
    {error && <FormAlert error={error} />}
    <div><button className="vb-outline-button" type="submit">{t('report.send')}</button> <button type="button" className="vb-link-button" onClick={() => setOpen(false)}>{t('common.cancel')}</button></div>
  </form>
}
