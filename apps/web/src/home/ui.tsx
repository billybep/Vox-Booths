import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { href } from '../lib/router'
import { WordReveal } from '../motion/WordReveal'
import { flipRtl, useT } from '../i18n'

export const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vb-blue'
export const pill = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold no-underline ' + focusRing
export const pillPrimary = pill + ' bg-fill text-on-fill hover:bg-fill-hover'
export const pillOutline = pill + ' border border-navy bg-transparent text-navy hover:bg-surface'
export const eyebrow = 'm-0 text-[13px] font-semibold uppercase tracking-[.12em] text-clay-ink'

export function HomeSection({ children, className = '', id, label }: { children: ReactNode; className?: string; id?: string; label?: string }) {
  return <section id={id} aria-label={label} className={'vb-shell py-10 md:py-14 ' + className}>{children}</section>
}

/** Section heading: Fraunces 400, 26px phone / 34px desktop. */
export function HomeHeading({ title, body, link, linkText, id, dot = false }: { title: ReactNode; body?: ReactNode; link?: string; linkText?: string; id?: string; dot?: boolean }) {
  const t = useT()
  return <div className="mb-5 flex items-end justify-between gap-4 md:mb-7">
    <div className="min-w-0">
      <h2 id={id} className="m-0 font-display text-[26px] font-normal leading-tight tracking-[-.01em] text-navy md:text-[34px] flex items-center gap-3">{dot && <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-live" />}{typeof title === 'string' ? <WordReveal text={title} /> : title}</h2>
      {body && <p className="m-0 mt-1.5 text-[15px] leading-relaxed text-ink-2">{body}</p>}
    </div>
    {link && <a className={'flex min-h-11 shrink-0 items-center gap-1.5 text-[14px] font-semibold text-navy no-underline hover:text-vb-blue-text hover:underline ' + focusRing} href={href(link)}>{linkText ?? t('common.viewAll')} <ArrowRight size={16} aria-hidden="true" className={flipRtl} /></a>}
  </div>
}

/** Horizontal scroll row on phones; `grid` classes take over from md. */
export function ScrollRow({ children, className = '', label }: { children: ReactNode; className?: string; label?: string }) {
  return <ul aria-label={label} className={'scroll-row m-0 -mx-4 flex list-none snap-x snap-mandatory scroll-px-4 gap-3 px-4 pb-1 md:mx-0 md:overflow-visible md:px-0 ' + className}>{children}</ul>
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="m-0 rounded-2xl border border-dashed border-line-warm bg-cream px-5 py-6 text-[15px] text-ink-2">{children}</p>
}
