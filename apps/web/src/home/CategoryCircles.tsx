'use client'
import { Tag } from 'lucide-react'
import { Media } from '../components/Cards'
import { href } from '../lib/router'
import type { HomeCategory } from './types'
import { focusRing } from './ui'
import { useT } from '../i18n'

/** Round category images: a scrolling row on phones, spread across the width from md. */
export function CategoryCircles({ categories }: { categories: HomeCategory[] }) {
  const t = useT()
  return <ul aria-label={t('home.categories')} className="scroll-row m-0 -mx-4 flex list-none gap-3.5 px-4 md:mx-0 md:flex-wrap md:justify-between md:gap-5 md:overflow-visible md:px-0">
    {categories.map((c) => <li key={c.slug} className="w-[76px] shrink-0 md:w-[104px]">
      <a href={href('/products?category=' + c.slug)} className={'group flex flex-col items-center gap-1.5 rounded-xl text-center text-[13px] font-medium text-navy no-underline md:gap-2.5 md:text-[14px] ' + focusRing}>
        <Media src={c.image} alt="" className="size-[76px] overflow-hidden rounded-full bg-[light-dark(#EFE6D9,#201D19)] md:size-[104px]"
          fallback={<div className="grid size-full place-items-center" aria-hidden="true"><Tag size={22} strokeWidth={1.5} className="text-ink-2" /></div>} />
        <span className="leading-tight group-hover:underline">{c.name}</span>
      </a>
    </li>)}
  </ul>
}
