'use client'
// Public Bazaar Days: the calendar (/bazaar-days) and one Bazaar Day with its booths (/bazaar-days/:slug).
// All data comes through src/lib/bazaarDays.ts (GET /api/bazaar-days?month=, GET /api/bazaar-days/:idOrSlug).
import { useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Clock, MapPin, Tent } from 'lucide-react'
import { useResource } from '../lib/useResource'
import { Async, EmptyState } from '../components/ui'
import { href } from '../lib/router'
import { LiveBadge } from '../home/LiveBadge'
import { StatusPill } from '../seller/ui'
import { WordReveal } from '../motion/WordReveal'
import { RemindMeButton, calendarHref } from '../features/follows'
import { flipRtl, useIntlLocale, useT } from '../i18n'
import {
  addMonths, claimDeadline, dayWhen, getBazaarDay, getBazaarDays, monthKey, monthTitle, phaseAt, type BazaarDay,
} from '../lib/bazaarDays'

type PublicBooth = { shopName: string; shopSlug: string; city: string; state: string; logo: string | null }
type DayWithBooths = BazaarDay & { booths: PublicBooth[] }

const visible = (days: BazaarDay[]) => days.filter((d) => d.status !== 'draft')
  .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))

function PhaseBadge({ day }: { day: BazaarDay }) {
  const t = useT()
  if (day.status === 'cancelled') return <StatusPill status="cancelled" label={t('days.cancelled')} />
  const phase = phaseAt(day)
  if (phase === 'live') return <LiveBadge label={t('shop.liveNow')} className="border border-line-warm" />
  if (phase === 'ended') return <StatusPill status="ended" label={t('days.ended')} />
  return <StatusPill status="published" label={t('days.upcoming')} />
}

export function BazaarDaysPage() {
  const t = useT(), locale = useIntlLocale()
  const [month, setMonth] = useState(() => monthKey())
  const res = useResource<BazaarDay[]>(() => getBazaarDays(month), [month])
  const btn = 'btn-reset inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-line bg-surface text-ink hover:border-vb-blue'
  return <div className="vb-shell pb-12 pt-4 md:pt-8">
    <header className="mb-6 max-w-[720px]">
      <p className="m-0 mb-2 text-[13px] font-semibold uppercase tracking-wide text-vb-blue-text">{t('nav.bazaarDays')}</p>
      <h1 className="m-0 mb-3 font-display text-[30px] font-normal leading-tight text-ink md:text-[40px]"><WordReveal text={t('days.title')} /></h1>
      <p className="m-0 text-[16px] leading-relaxed text-muted">{t('days.intro')}</p>
    </header>
    <div className="mb-5 flex items-center gap-3">
      <button type="button" className={btn} aria-label={t('days.prevMonth')} onClick={() => setMonth((m) => addMonths(m, -1))}><ChevronLeft size={20} aria-hidden="true" className={flipRtl} /></button>
      <h2 className="m-0 min-w-[10ch] text-center font-sans text-[18px] font-semibold text-ink" aria-live="polite">{monthTitle(month, locale)}</h2>
      <button type="button" className={btn} aria-label={t('days.nextMonth')} onClick={() => setMonth((m) => addMonths(m, 1))}><ChevronRight size={20} aria-hidden="true" className={flipRtl} /></button>
    </div>
    <Async resource={res} skeleton={{ variant: 'list', count: 3 }} errorTitle={t('days.loadError')}>
      {(days) => {
        const list = visible(days)
        return list.length
          ? <ul className="m-0 grid list-none gap-4 p-0 md:grid-cols-2 xl:grid-cols-3">{list.map((d) => <li key={d.id}><DayCard day={d} /></li>)}</ul>
          : <EmptyState compact icon={Tent} title={t('days.noneTitle')} body={t('days.noneBody')}
            cta={{ label: t('nav.shopAll'), href: '/products' }} />
      }}
    </Async>
  </div>
}

function DayCard({ day }: { day: BazaarDay }) {
  const t = useT(), locale = useIntlLocale()
  const cancelled = day.status === 'cancelled'
  return <a href={href('/bazaar-days/' + encodeURIComponent(day.slug))}
    className="flex h-full flex-col gap-3 rounded-[14px] border-2 border-line bg-surface p-4 text-ink no-underline hover:border-vb-blue focus-visible:border-vb-blue">
    <div className="flex items-start justify-between gap-3">
      <h3 className={'m-0 font-display text-[20px] font-normal leading-snug ' + (cancelled ? 'text-muted line-through' : 'text-ink')} dir="auto">{day.name}</h3>
      <PhaseBadge day={day} />
    </div>
    {day.theme && <p className="m-0 text-[14px] leading-relaxed text-muted rtl:text-right" dir="auto">{day.theme}</p>}
    <p className="m-0 mt-auto flex items-center gap-2 text-[14px] text-ink"><CalendarDays size={16} aria-hidden="true" className="shrink-0 text-vb-blue" />{dayWhen(day, locale)}</p>
    {!cancelled && <p className="m-0 flex items-center gap-2 text-[14px] text-muted"><Tent size={16} aria-hidden="true" className="shrink-0" />{t('days.booths', { claimed: day.claimedCount, capacity: day.capacity })}</p>}
  </a>
}

export function BazaarDayPage({ slug, initial }: { slug: string; initial?: DayWithBooths | null }) {
  const t = useT()
  const res = useResource<DayWithBooths>(() => getBazaarDay(slug) as Promise<DayWithBooths>, [slug], { initial: initial ?? null })
  return <div className="vb-shell pb-12 pt-4 md:pt-8">
    <a href={href('/bazaar-days')} className="mb-4 inline-flex min-h-11 items-center gap-1 text-[14px] font-semibold text-vb-blue no-underline"><ChevronLeft size={16} aria-hidden="true" className={flipRtl} />{t('days.all')}</a>
    <Async resource={res} skeleton={{ variant: 'detail' }} errorTitle={t('days.notFound')}>
      {(day) => <DayDetail day={day} />}
    </Async>
  </div>
}

function DayDetail({ day }: { day: DayWithBooths }) {
  const t = useT(), locale = useIntlLocale()
  const [note, setNote] = useState('')
  const cancelled = day.status === 'cancelled'
  const phase = phaseAt(day)
  const deadline = claimDeadline(day, locale)
  const booths = [...(day.booths || [])].sort((a, b) => a.shopName.localeCompare(b.shopName))
  return <>
    <header className="mb-6 max-w-[760px]">
      <div className="mb-3"><PhaseBadge day={day} /></div>
      <h1 className="m-0 mb-3 font-display text-[30px] font-normal leading-tight text-ink md:text-[40px]"><bdi><WordReveal text={day.name} /></bdi></h1>
      {day.theme && <p className="m-0 mb-4 text-[16px] leading-relaxed text-muted rtl:text-right" dir="auto">{day.theme}</p>}
      {day.description?.trim() && <p data-bazaar-description dir="auto" className="m-0 mb-4 max-w-[46rem] whitespace-pre-line break-words text-[15px] leading-relaxed text-ink rtl:text-right">{day.description.trim()}</p>}
      <p className="m-0 flex items-center gap-2 text-[15px] text-ink"><CalendarDays size={18} aria-hidden="true" className="shrink-0 text-vb-blue" />{dayWhen(day, locale)}</p>
      {cancelled
        ? <p className="m-0 mt-3 rounded-xl bg-warn-wash p-3.5 text-[14px] text-warn">{t('days.wasCancelled')}</p>
        : <p className="m-0 mt-2 flex items-center gap-2 text-[15px] text-muted"><Tent size={18} aria-hidden="true" className="shrink-0" />{t('days.booths', { claimed: day.claimedCount, capacity: day.capacity })}</p>}
      {!cancelled && phase === 'upcoming' && deadline && <p className="m-0 mt-2 flex items-center gap-2 text-[14px] text-muted"><Clock size={16} aria-hidden="true" className="shrink-0" />{t('days.claimUntil', { date: deadline })} <a className="font-semibold text-vb-blue" href={href('/sell')}>{t('nav.openShop')}</a></p>}
      {!cancelled && phase === 'upcoming' && <>
        <div className="mt-5 flex flex-wrap gap-2">
          <RemindMeButton day={day} onNote={setNote} className="vbx-btn min-h-12 flex-1 sm:flex-none" />
          <a className="vbx-btn-outline min-h-12 flex-1 sm:flex-none" href={calendarHref(day.slug)}><CalendarDays size={17} aria-hidden="true" /> {t('hero.addCalendar')}</a>
        </div>
        <p role="status" className="m-0 mt-2 min-h-5 text-[14px] text-muted">{note}</p>
      </>}
    </header>
    <section aria-labelledby="booths-title">
      <h2 id="booths-title" className="m-0 mb-4 font-display text-[24px] font-normal text-ink"><WordReveal text={t('days.meet')} /></h2>
      {booths.length
        ? <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">{booths.map((b) => <li key={b.shopSlug}>
          <a href={href('/shop/' + encodeURIComponent(b.shopSlug))} className="flex min-h-16 items-center gap-3 rounded-[14px] border border-line bg-surface p-3 text-ink no-underline hover:border-vb-blue">
            {b.logo
              ? <img src={b.logo} alt="" width={48} height={48} className="size-12 shrink-0 rounded-full object-cover" />
              : <span aria-hidden="true" className="flex size-12 shrink-0 items-center justify-center rounded-full bg-canvas font-semibold text-vb-blue">{b.shopName.slice(0, 1)}</span>}
            <span className="min-w-0">
              <span className="block truncate font-semibold rtl:text-right" dir="auto">{b.shopName}</span>
              <span className="flex items-center gap-1 text-[13px] text-muted"><MapPin size={13} aria-hidden="true" /><bdi>{b.city}, {b.state}</bdi></span>
            </span>
          </a>
        </li>)}</ul>
        : <EmptyState compact icon={Tent} title={t('days.noBooths')}
          body={t(cancelled ? 'days.noBoothsCancelled' : 'days.noBoothsBody')}
          cta={cancelled ? { label: t('nav.shopAll'), href: '/products' } : { label: t('nav.openShop'), href: '/sell' }} />}
    </section>
  </>
}
