import { Lock, ShieldCheck, UserRound, Video } from 'lucide-react'
import { href } from '../lib/router'
import { useT, type MessageKey } from '../i18n'

const ITEMS: { icon: typeof Lock; title: MessageKey; short: MessageKey; sub: MessageKey; path?: string }[] = [
  { icon: UserRound, title: 'trust.makers', short: 'trust.makersShort', sub: 'trust.makersSub' },
  { icon: Video, title: 'trust.live', short: 'trust.liveShort', sub: 'trust.liveSub' },
  { icon: Lock, title: 'trust.secure', short: 'trust.secure', sub: 'trust.secureSub' },
  { icon: ShieldCheck, title: 'help.buyerPromise', short: 'help.buyerPromise', sub: 'trust.promiseSub', path: '/help/buyer-promise' },
]

/** Phone: a scrolling row of chips. From md: a card that overlaps the bottom of the hero. */
export function TrustBar() {
  const t = useT()
  return <>
    <ul aria-label={t('trust.label')} className="scroll-row m-0 flex list-none gap-2 border-b border-line-warm px-4 py-3.5 md:hidden">
      {ITEMS.map(({ short, path }) => <li key={short} className="shrink-0 whitespace-nowrap rounded-full border border-line-warm px-3 py-1.5 text-[13px] text-navy">
        {path ? <a href={href(path)} className="text-inherit no-underline hover:underline">{t(short)}</a> : t(short)}
      </li>)}
    </ul>
    <div className="relative mx-auto -mt-7 hidden max-w-[1100px] px-6 md:block">
      <ul aria-label={t('trust.label')} className="m-0 grid list-none grid-cols-2 rounded-2xl border border-line-warm bg-surface p-0 shadow-[0_8px_24px_rgba(11,26,48,.06)] lg:grid-cols-4">
        {ITEMS.map(({ icon: Icon, title, sub, path }) => <li key={title} className="flex items-center gap-3 px-5 py-[18px]">
          <Icon size={22} strokeWidth={1.6} aria-hidden="true" className="shrink-0 text-navy" />
          <div>
            <p className="m-0 text-[14px] font-semibold text-navy">{path ? <a href={href(path)} className="text-inherit no-underline hover:underline">{t(title)}</a> : t(title)}</p>
            <p className="m-0 text-[13px] text-ink-2">{t(sub)}</p>
          </div>
        </li>)}
      </ul>
    </div>
  </>
}
