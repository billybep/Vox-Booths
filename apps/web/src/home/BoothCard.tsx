import { Media } from '../components/Cards'
import { href } from '../lib/router'
import { LiveBadge } from './LiveBadge'
import { RevealCard } from '../motion/RevealCard'

export interface BoothCardProps {
  slug: string
  name: string
  cover?: string | null
  /** e.g. "Throwing mugs". */
  activity?: string
  /** Two-letter state code. */
  state?: string
  live?: boolean
}

/** A maker's booth: photo, Live badge, name, "activity · state". Generic: reused by the Bazaar Day pages. */
export function BoothCard({ slug, name, cover, activity, state, live = false }: BoothCardProps) {
  return <RevealCard><a href={href('/shop/' + slug)} className={'group block h-full overflow-hidden rounded-xl border-2 bg-surface text-navy no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vb-blue md:rounded-[14px] ' + (live ? 'border-live' : 'border-line-warm')}>
    <div className="relative h-[130px] bg-[light-dark(#E6DCCD,#26221D)] md:aspect-[16/10] md:h-auto">
      <Media src={cover} alt="" className="size-full" />
      {live && <LiveBadge className="absolute left-2 top-2 md:left-2.5 md:top-2.5" />}
    </div>
    <div className="px-3 py-2.5 md:px-3.5 md:py-3">
      <p className="m-0 text-[14px] font-semibold group-hover:underline md:text-[15px] rtl:text-right" dir="auto">{name}</p>
      {(activity || state) && <p className="m-0 text-[13px] text-ink-2 md:text-[14px]">{[activity, state].filter(Boolean).join(' · ')}</p>}
    </div>
  </a></RevealCard>
}
