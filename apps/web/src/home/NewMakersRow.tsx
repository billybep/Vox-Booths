import { Media } from '../components/Cards'
import { href } from '../lib/router'
import type { HomeShop } from './types'
import { focusRing } from './ui'
import { TextArrow, useT } from '../i18n'

/** Phone: scrolling avatars with names. From md: one bordered row of avatar · name · state. */
export function NewMakersRow({ shops }: { shops: HomeShop[] }) {
  const t = useT()
  return <div className="md:flex md:flex-wrap md:items-center md:gap-x-6 md:gap-y-4 md:rounded-2xl md:border md:border-line-warm md:px-5 md:py-[18px]">
    <h2 className="m-0 mb-2.5 text-[15px] font-semibold text-navy md:mb-0 md:me-2">{t('home.newMakers')}</h2>
    <ul aria-label={t('home.newMakersList')} className="scroll-row m-0 -mx-4 flex list-none gap-3.5 px-4 md:contents">
      {shops.map((s) => <li key={s.slug} className="w-[72px] shrink-0 md:w-auto">
        <a href={href('/shop/' + s.slug)} className={'flex flex-col items-center gap-1.5 rounded-lg text-center text-[13px] font-medium text-navy no-underline hover:underline md:min-h-11 md:flex-row md:gap-2.5 md:text-[14px] ' + focusRing}>
          <Media src={s.logo} alt="" className="size-12 shrink-0 overflow-hidden rounded-full bg-cream md:size-9" />
          <span className="leading-tight"><bdi>{s.name}</bdi><span className="hidden md:inline">{s.state ? ` · ${s.state}` : ''}</span></span>
        </a>
      </li>)}
    </ul>
    <a href={href('/makers')} className={'hidden min-h-11 items-center rounded text-[14px] font-semibold text-navy no-underline hover:text-vb-blue-text md:ms-auto md:inline-flex ' + focusRing}>{t('common.seeAll')} <TextArrow className="ms-1" /></a>
  </div>
}
