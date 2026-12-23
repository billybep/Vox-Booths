'use client'
import { Tag } from 'lucide-react'
import { Media } from '../components/Cards'
import { href } from '../lib/router'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { browseEntries, browseHref, type BrowseEntry } from '../lib/browse'
import type { HomeCategory, HomeProduct } from './types'
import { focusRing } from './ui'
import { useT } from '../i18n'

const firstPhoto = (items: HomeProduct[] | undefined) => items?.find((p) => p.images?.[0])?.images?.[0] ?? null

/** Photos for the entries Marketplace Admin has not given one: the newest live listing with a photo in that entry
 *  (like Etsy's category circles). Only those entries are asked for; an entry with no listing photo keeps the icon. */
function useListingPhotos(entries: (BrowseEntry & { image: string | null })[]) {
  const missing = entries.filter((e) => !e.image)
  return useResource<Record<string, string | null>>(async () => {
    const pairs = await Promise.all(missing.map(async (e) => {
      try {
        const r: { items: HomeProduct[] } = await api.catalog.products(e.tags.length ? { tags: e.tags.join(','), limit: 8 } : { category: e.category, limit: 8 })
        return [e.key, firstPhoto(r.items)] as const
      } catch { return [e.key, null] as const }
    }))
    return Object.fromEntries(pairs)
  }, [missing.map((e) => e.key).join(',')])
}

/** Round category photos, every browse entry including Personalized Gifts (the same list as the category bar):
 *  a scrolling row on phones, spread across the width from md. */
export function CategoryCircles({ categories, personalizedImage = null }: { categories: HomeCategory[]; personalizedImage?: string | null }) {
  const t = useT()
  const entries = browseEntries(categories).map((e) => ({ ...e, image: e.tags.length ? personalizedImage : categories.find((c) => c.slug === e.category)?.image || null }))
  const photos = useListingPhotos(entries)
  return <ul aria-label={t('home.categories')} className="scroll-row m-0 -mx-4 flex list-none gap-3.5 px-4 md:mx-0 md:flex-wrap md:justify-between md:gap-5 md:overflow-visible md:px-0">
    {entries.map((e) => <li key={e.key} className="w-[76px] shrink-0 md:w-[104px]">
      <a href={href(browseHref(e))} className={'group flex flex-col items-center gap-1.5 rounded-xl text-center text-[13px] font-medium text-navy no-underline md:gap-2.5 md:text-[14px] ' + focusRing}>
        <Media src={e.image || photos.data?.[e.key] || null} alt="" className="size-[76px] overflow-hidden rounded-full bg-[light-dark(#EFE6D9,#201D19)] md:size-[104px]"
          fallback={<div className="grid size-full place-items-center" aria-hidden="true"><Tag size={22} strokeWidth={1.5} className="text-ink-2" /></div>} />
        <span className="leading-tight group-hover:underline">{e.name}</span>
      </a>
    </li>)}
  </ul>
}
