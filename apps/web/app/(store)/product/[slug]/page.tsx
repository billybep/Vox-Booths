import type { Metadata } from 'next'
import { getLocale } from '../../../../src/i18n/server'
import { translate } from '../../../../src/i18n/translate'
import { notFound } from 'next/navigation'
import { ProductPage } from '../../../../src/views/Product'
import { serverGet } from '../../../../src/lib/server-api'
import { absoluteUrl, shareImageMetadata } from '../../../../src/lib/shareImage'

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const r = await serverGet('/api/products/' + encodeURIComponent(slug))
  if (!r.data) return { title: translate(await getLocale(), 'meta.itemMissing') }
  const p = r.data.product
  const description = (p.description || p.title).slice(0, 155)
  const share = shareImageMetadata([...p.images, r.data.shop.cover], p.title)
  return { title: translate(await getLocale(), 'meta.itemBy', { title: p.title, shop: r.data.shop.name }), description, alternates: { canonical: `/product/${p.slug}` },
    openGraph: { title: p.title, description, type: 'website', ...share.openGraph }, twitter: share.twitter }
}

export default async function Page({ params }: Props) {
  const { slug } = await params
  const r = await serverGet('/api/products/' + encodeURIComponent(slug))
  if (r.notFound) notFound()
  const p = r.data?.product
  const jsonLd = p && { '@context': 'https://schema.org', '@type': 'Product', name: p.title, ...(p.images.length ? { image: p.images.map(absoluteUrl) } : {}), description: p.description, sku: p.id,
    brand: { '@type': 'Brand', name: r.data.shop.name },
    offers: { '@type': 'Offer', priceCurrency: 'USD', price: ((p.salePriceCents ?? p.priceCents) / 100).toFixed(2), availability: p.stock === 0 ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock' },
    ...(p.ratingCount ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: p.ratingAvg, reviewCount: p.ratingCount } } : {}) }
  return <>
    {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />}
    <ProductPage slug={slug} initial={r.data} />
  </>
}
