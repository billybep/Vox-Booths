'use client'
// Product shelves built from the browser's own lists: Recently viewed (state/recent) and Saved (state/saved), plus a
// plain API list. Each shelf is hidden while empty, so a first-time visitor sees nothing extra.
import { useEffect, useState } from 'react'
import { api } from '../api'
import { SectionHeading } from './Layout'
import { ProductCard, ProductGrid } from './Cards'
import { useRecent } from '../state/recent'
import { useProductsBySlugs } from '../lib/useProductsBySlugs'
import { useT } from '../i18n'

/** Up to `max` cards under a heading; nothing at all when `items` is empty. */
export function ProductShelf({ title, items, max = 4, link, linkText, className = '', label }: { title: string; items: any[]; max?: number; link?: string; linkText?: string; className?: string; label?: string }) {
  if (!items.length) return null
  return <section className={className} aria-label={label || title} data-shelf={label || title}>
    <SectionHeading title={title} link={link} linkText={linkText} />
    <ProductGrid className="md:grid-cols-4">{items.slice(0, max).map((p) => <li key={p.id}><ProductCard product={p} /></li>)}</ProductGrid>
  </section>
}

/** The products this browser opened last, newest first (`exclude`: the product on screen). */
export function RecentlyViewed({ exclude, className = '', max = 4 }: { exclude?: string; className?: string; max?: number }) {
  const t = useT()
  const recent = useRecent()
  const slugs = recent.ready ? recent.slugs.filter((s) => s !== exclude).slice(0, max) : []
  const { items } = useProductsBySlugs(slugs)
  return <ProductShelf title={t('recent.title')} items={items} max={max} className={className} />
}

/** Saved items (wishlist), newest first. */
export function SavedShelf({ slugs, className = '' }: { slugs: string[]; className?: string }) {
  const t = useT()
  const { items } = useProductsBySlugs(slugs.slice(0, 4))
  return <ProductShelf title={t('cart.savedTitle')} items={items} link="/account/saved" linkText={t('common.viewAll')} className={className} />
}

/** The best-rated listings (GET /api/products?sort=rating). */
export function TopRatedShelf({ className = '' }: { className?: string }) {
  const t = useT()
  const [items, setItems] = useState<any[]>([])
  useEffect(() => {
    let alive = true
    api.catalog.products({ sort: 'rating', limit: 4 }).then((r: { items: any[] }) => alive && setItems(r.items)).catch(() => {})
    return () => { alive = false }
  }, [])
  return <ProductShelf title={t('cart.topRated')} items={items} link="/products?sort=rating" linkText={t('nav.shopAll')} className={className} />
}
