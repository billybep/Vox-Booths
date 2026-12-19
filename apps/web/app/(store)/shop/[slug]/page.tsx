import type { Metadata } from 'next'
import { getLocale } from '../../../../src/i18n/server'
import { translate } from '../../../../src/i18n/translate'
import { notFound } from 'next/navigation'
import { ShopPage } from '../../../../src/views/Shop'
import { serverGet } from '../../../../src/lib/server-api'
import { shareImageMetadata } from '../../../../src/lib/shareImage'

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const r = await serverGet('/api/shops/' + encodeURIComponent(slug))
  if (!r.data) return { title: translate(await getLocale(), 'meta.shopMissing') }
  const s = r.data.shop
  const description = (s.tagline || s.story || `${s.name}, an independent maker in ${s.city}, ${s.state}.`).slice(0, 155)
  const share = shareImageMetadata([s.cover, s.logo], `${s.name}, ${s.city}, ${s.state}`)
  return { title: `${s.name} · ${s.city}, ${s.state}`, description, alternates: { canonical: `/shop/${s.slug}` }, openGraph: { title: s.name, description, ...share.openGraph }, twitter: share.twitter }
}

export default async function Page({ params }: Props) {
  const { slug } = await params
  const r = await serverGet('/api/shops/' + encodeURIComponent(slug))
  if (r.notFound) notFound()
  return <ShopPage slug={slug} initial={r.data} />
}
