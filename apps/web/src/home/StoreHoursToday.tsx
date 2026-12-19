'use client'
import { href } from '../lib/router'
import type { StoreHours } from '../lib/mocks/bazaarDay'
import type { HomeShop } from './types'
import { focusRing } from './ui'
import { WordReveal } from '../motion/WordReveal'
import { useT } from '../i18n'

/** Today's store hours, open booths first. Rows whose shop is unknown are skipped. */
export function StoreHoursToday({ hours, shops }: { hours: StoreHours[]; shops: Map<string, HomeShop> }) {
  const t = useT()
  const rows = hours.filter((h) => shops.has(h.shopSlug)).sort((a, b) => Number(b.liveNow) - Number(a.liveNow))
  return <div>
    <h2 className="m-0 mb-2.5 text-[15px] font-semibold text-navy md:mb-[18px] md:font-display md:text-[34px] md:font-normal"><WordReveal text={t('hours.title')} /></h2>
    {rows.length === 0 ? <p className="m-0 text-[14px] text-ink-2">{t('hours.none')}</p> :
    <ul className="m-0 list-none p-0 md:rounded-[14px] md:border md:border-line-warm">
      {rows.map((h) => { const s = shops.get(h.shopSlug)!; return <li key={h.shopSlug} className="md:[&+&]:border-t md:[&+&]:border-line-warm">
        <a href={href('/shop/' + s.slug)} className={'flex min-h-11 items-center justify-between gap-3 text-[14px] text-navy no-underline hover:underline md:px-4 md:py-3.5 ' + focusRing}>
          <span className="min-w-0 truncate md:font-semibold"><bdi>{s.name}</bdi></span>
          <span className={'shrink-0 ' + (h.liveNow ? 'font-semibold text-live-ink' : 'text-ink-warm')}>{h.liveNow ? <><span aria-hidden="true">● </span>{t('open.title')}</> : <bdi>{h.hoursLabel}</bdi>}</span>
        </a>
      </li> })}
    </ul>}
  </div>
}
