'use client'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import Image from 'next/image'
import { href } from '../lib/router'
import type { BazaarEvent, HeroMaker } from '../lib/mocks/bazaarDay'
import type { HomeShop } from './types'
import { Countdown } from './Countdown'
import { eyebrow, focusRing, pillOutline, pillPrimary } from './ui'
import { WordReveal } from '../motion/WordReveal'
import { RemindMeButton, calendarHref } from '../features/follows'
import { TextArrow, flipRtl, useDir, useIntlLocale, useT } from '../i18n'

const tz = 'America/New_York'

export interface HeroLiveMaker { shop: HomeShop; live: boolean; activity?: string }

/** An extra hero photo shown after the maker photo. `position` is Tailwind object-position classes (crop focus). */
export interface HeroPhoto { src: string; alt: string; position?: string }
const DEFAULT_POSITION = 'object-[50%_60%] min-[40rem]:object-[48%_55%] lg:object-[50%_58%]'
/** How long each photo stays before the next one fades in on its own. */
export const HERO_AUTOPLAY_MS = 6000

export function NextBazaarDayHero({ event, heroMaker, maker, morePhotos = [] }: { event: BazaarEvent | null; heroMaker: HeroMaker | null; maker?: HeroLiveMaker; morePhotos?: HeroPhoto[] }) {
  const t = useT(), locale = useIntlLocale(), rtl = useDir() === 'rtl'
  const longDate = (iso: string) => new Date(iso).toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric', timeZone: tz })
  const shortDate = (iso: string) => new Date(iso).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz })
  const [note, setNote] = useState('')
  // Slide 1 is the maker photo; further photos crossfade in the same full-bleed box (no layout change).
  const slides: HeroPhoto[] = [...(heroMaker ? [{ src: heroMaker.photo, alt: heroMaker.alt }] : []), ...morePhotos]
  const [slide, setSlide] = useState(0)
  // The photos change on their own every HERO_AUTOPLAY_MS, with no control to turn that off. An arrow or a swipe
  // still changes the photo and restarts the wait. They hold still while the pointer or keyboard focus is on the hero
  // (so the text can be read) and while the tab is hidden. Visitors who ask the system for less motion get no
  // autoplay. Screen readers hear the counter only after a manual change, not every few seconds.
  const [auto, setAuto] = useState(true)
  const [held, setHeld] = useState(false)
  const [manual, setManual] = useState(false)
  useEffect(() => { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setAuto(false) }, [])
  useEffect(() => {
    if (!auto || held || slides.length < 2) return
    const timer = setTimeout(() => { if (!document.hidden) { setManual(false); setSlide((i) => (i + 1) % slides.length) } }, HERO_AUTOPLAY_MS)
    return () => clearTimeout(timer)
  }, [auto, held, slide, slides.length])
  const go = (d: number) => { setManual(true); setSlide((i) => (i + d + slides.length) % slides.length) }
  const touch = useRef<{ x: number; y: number } | null>(null)
  const onTouchStart = (e: React.TouchEvent) => { const t = e.touches[0]; touch.current = t ? { x: t.clientX, y: t.clientY } : null }
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = touch.current, t = e.changedTouches[0]; touch.current = null
    if (!s || !t) return
    const dx = t.clientX - s.x, dy = t.clientY - s.y
    // Swipe toward the reading direction's start for the next photo (left in English, right in Arabic).
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) go((dx < 0) !== rtl ? 1 : -1)
  }
  const arrow = 'btn-reset hidden size-11 items-center justify-center rounded-full bg-surface/90 text-navy shadow-[0_4px_14px_rgba(11,26,48,.12)] hover:bg-surface ' + focusRing
  const controls = slides.length > 1 && <div className="flex items-center gap-2">
    <button type="button" className={arrow + ' min-[40rem]:inline-flex'} aria-label={t('hero.prev')} onClick={() => go(-1)}><ChevronLeft size={20} aria-hidden="true" className={flipRtl} /></button>
    <p className="m-0 rounded-full bg-surface/90 px-3 py-1.5 text-[13px] font-semibold tabular-nums text-navy" aria-live={manual ? 'polite' : 'off'}><span className="vb-sr-only">{t('hero.photo')} </span><bdi dir="ltr">{slide + 1}/{slides.length}</bdi></p>
    <button type="button" className={arrow + ' min-[40rem]:inline-flex'} aria-label={t('hero.nextPhoto')} onClick={() => go(1)}><ChevronRight size={20} aria-hidden="true" className={flipRtl} /></button>
  </div>
  // One full-bleed photo behind the whole hero. From 640px a horizontal overlay fades it into cream behind
  // the text: solid cream to 30%, a soft transition to 55%, transparent from 60% (the one gradient the
  // brief allows). The photo is positioned so the subject sits in the right ~60%. Phone: photo on top,
  // a short vertical fade into cream, text below on cream.
  const card = maker && <div className="flex min-h-11 flex-wrap items-center gap-x-3.5 gap-y-1 rounded-xl bg-surface px-3 py-2.5 shadow-[0_8px_24px_rgba(11,26,48,.10)] min-[40rem]:rounded-2xl min-[40rem]:px-[18px] min-[40rem]:py-3.5">
    {maker.live && <span aria-hidden="true" className="size-2 rounded-full bg-live min-[40rem]:size-2.5" />}
    <div className="min-w-0">
      <p className="m-0 text-[13px] font-semibold text-navy min-[40rem]:text-[14px]">{maker.live ? t.rich('hero.isLive', { name: <bdi>{maker.shop.name}</bdi> }) : <bdi>{maker.shop.name}</bdi>}</p>
      {maker.activity && <p className="m-0 hidden text-[14px] text-ink-2 lg:block"><bdi>{[maker.activity, maker.shop.stateName || maker.shop.state].filter(Boolean).join(' · ')}</bdi></p>}
    </div>
    <a href={href('/shop/' + maker.shop.slug)} className={'inline-flex min-h-11 items-center rounded text-[13px] font-semibold text-vb-blue-text no-underline hover:underline min-[40rem]:text-[14px] ' + focusRing}>{t('hero.walkIn')}&nbsp;<TextArrow /></a>
  </div>
  const hold = slides.length > 1 ? {
    onMouseEnter: () => setHeld(true), onMouseLeave: () => setHeld(false),
    onFocus: () => setHeld(true), onBlur: (e: React.FocusEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHeld(false) },
  } : {}
  return <section aria-labelledby="hero-title" aria-roledescription={slides.length > 1 ? t('hero.carousel') : undefined} className="relative isolate overflow-hidden bg-cream" {...hold}>
    <div className="relative h-[240px] min-[40rem]:absolute min-[40rem]:inset-0 min-[40rem]:h-auto" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      {/* The photo box starts under the solid cream (from 640px), which shifts the market's centre into the right part.
          Its width (100% / 70% / 76% of the screen) is what `sizes` tells the browser, so it fetches no larger file than it shows. */}
      <div className="absolute inset-0 min-[40rem]:start-[30%] lg:start-[24%]">
      {slides.length ? slides.map((s, i) => <Image key={s.src} src={s.src} alt={i === slide ? s.alt : ''} aria-hidden={i === slide ? undefined : true} fill priority={i === 0} sizes="(min-width: 1024px) 76vw, (min-width: 640px) 70vw, 100vw"
        className={'object-cover transition-opacity duration-700 ease-out motion-reduce:transition-none ' + (s.position || DEFAULT_POSITION) + (i === slide ? ' opacity-100' : ' opacity-0')} />)
        : <div aria-hidden="true" className="absolute inset-0 bg-[light-dark(#E6DCCD,#26221D)]" />}
      </div>
      <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-16 bg-[linear-gradient(to_bottom,transparent,var(--color-cream))] min-[40rem]:inset-0 min-[40rem]:h-auto min-[40rem]:bg-[linear-gradient(to_right,var(--color-cream)_0%,var(--color-cream)_45%,color-mix(in_srgb,var(--color-cream)_85%,transparent)_55%,color-mix(in_srgb,var(--color-cream)_35%,transparent)_64%,transparent_72%)] lg:bg-[linear-gradient(to_right,var(--color-cream)_0%,var(--color-cream)_30%,color-mix(in_srgb,var(--color-cream)_80%,transparent)_40%,color-mix(in_srgb,var(--color-cream)_30%,transparent)_50%,transparent_58%)] min-[40rem]:rtl:bg-[linear-gradient(to_left,var(--color-cream)_0%,var(--color-cream)_45%,color-mix(in_srgb,var(--color-cream)_85%,transparent)_55%,color-mix(in_srgb,var(--color-cream)_35%,transparent)_64%,transparent_72%)] lg:rtl:bg-[linear-gradient(to_left,var(--color-cream)_0%,var(--color-cream)_30%,color-mix(in_srgb,var(--color-cream)_80%,transparent)_40%,color-mix(in_srgb,var(--color-cream)_30%,transparent)_50%,transparent_58%)]" />
      {card && <div className="absolute start-3 top-3 min-[40rem]:hidden">{card}</div>}
      {controls && <div className="absolute bottom-4 end-3 min-[40rem]:hidden">{controls}</div>}
    </div>
    <div className="relative mx-auto max-w-[1240px] min-[40rem]:flex min-[40rem]:min-h-[540px] min-[40rem]:items-center min-[40rem]:px-6">
      {(card || controls) && <div className="absolute bottom-14 end-6 hidden flex-col items-end gap-3 min-[40rem]:flex">{card}{controls}</div>}
      <div className="min-w-0 px-4 pb-[26px] pt-2 min-[40rem]:w-[58%] min-[40rem]:px-0 min-[40rem]:pb-24 min-[40rem]:pt-16 lg:w-[50%] lg:pb-[104px]">
        {event ? <>
          <p className={eyebrow}><span className="min-[40rem]:hidden">{t('hero.next', { date: shortDate(event.startsAt) })}</span><span className="hidden min-[40rem]:inline">{t('hero.next', { date: longDate(event.startsAt) })}</span></p>
          <h1 id="hero-title" className="m-0 mb-2.5 mt-2.5 font-display text-[36px] font-normal leading-[1.08] text-navy [text-wrap:balance] min-[40rem]:mb-4 min-[40rem]:mt-3.5 min-[40rem]:text-[48px] min-[40rem]:leading-[1.04] lg:text-[60px]"><bdi><WordReveal text={event.name} /></bdi></h1>
          {event.blurb && <p className="m-0 mb-4 max-w-[480px] text-[15px] leading-[1.55] text-ink-warm min-[40rem]:mb-6 min-[40rem]:text-[17px] min-[40rem]:leading-relaxed" dir="auto">{event.blurb}</p>}
          <div className="mb-4 min-[40rem]:mb-[26px] min-[40rem]:flex min-[40rem]:flex-wrap min-[40rem]:items-center min-[40rem]:gap-2.5">
            <Countdown startsAt={event.startsAt} endsAt={event.endsAt} booths={event.boothCount} />
            <p className="m-0 mt-2 text-[13px] text-ink-warm min-[40rem]:mt-0 min-[40rem]:ps-1.5 min-[40rem]:text-[14px]"><bdi>{event.timeLabel}</bdi></p>
          </div>
          <div className="flex flex-col gap-2 min-[40rem]:flex-row min-[40rem]:flex-wrap min-[40rem]:gap-3">
            <RemindMeButton day={event} onNote={setNote} className={'btn-reset min-h-12 w-full gap-2 min-[40rem]:w-auto min-[40rem]:px-6 ' + pillPrimary} />
            <div className="flex gap-2 min-[40rem]:contents">
              <a className={'min-h-11 flex-1 min-[40rem]:min-h-12 min-[40rem]:flex-none min-[40rem]:px-6 ' + pillOutline} href={event.calendarUrl || calendarHref(event.id)}>{t('hero.addCalendar')}</a>
              {event.boothMapUrl && <a className={'inline-flex min-h-11 flex-1 items-center justify-center rounded px-1.5 text-[14px] font-semibold text-vb-blue-text no-underline hover:underline min-[40rem]:min-h-12 min-[40rem]:flex-none ' + focusRing} href={href(event.boothMapUrl)}><span className="min-[40rem]:hidden">{t('hero.boothMap')} <TextArrow /></span><span className="hidden min-[40rem]:inline">{t('hero.seeBoothMap')} <TextArrow /></span></a>}
            </div>
          </div>
          <p role="status" className="m-0 mt-2 min-h-5 text-[14px] text-ink-2">{note}</p>
        </> : <>
          <h1 id="hero-title" className="m-0 font-display text-[36px] font-normal leading-[1.06] text-navy min-[40rem]:text-[48px] lg:text-[60px]"><WordReveal text={t('home.open247')} /></h1>
          <p className="m-0 mt-4 max-w-[480px] text-[16px] leading-relaxed text-ink-warm">{t('hero.announce')}</p>
          <div className="mt-6"><a className={pillPrimary} href={href('/products')}>{t('nav.shopAll')}</a></div>
        </>}
      </div>
    </div>
  </section>
}
