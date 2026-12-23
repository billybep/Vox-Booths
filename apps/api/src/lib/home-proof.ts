// Social proof for the home page, from real marketplace data only (no invented testimonials or counts):
// how many approved makers, live listings and states, the published review count and average, and the newest
// verified-purchase reviews with something to say. Buyers are shown as "First L." (rule 7 spirit: no full names on
// the home page), and only reviews on live listings of approved shops are used.
import { sql } from './db'

export type HomeReview = {
  id: string; authorName: string; rating: number; body: string; createdAt: string
  product: { slug: string; title: string; image: string | null }
  shop: { slug: string; name: string }
}
export type HomeProof = { makers: number; listings: number; states: number; reviewCount: number; averageRating: number | null; reviews: HomeReview[] }

const QUOTE_MAX = 220
/** "Jane Parker" → "Jane P.", "jane" → "Jane", "" → "A verified buyer" is left to the page (null). */
export function shortName(full: string | null | undefined): string | null {
  const parts = String(full ?? '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return null
  const cap = (w: string) => w.charAt(0).toLocaleUpperCase('en-US') + w.slice(1)
  return parts.length === 1 ? cap(parts[0]) : `${cap(parts[0])} ${parts[parts.length - 1].charAt(0).toLocaleUpperCase('en-US')}.`
}

/** Shortens on a word boundary and adds an ellipsis. */
export function clipQuote(text: string, max = QUOTE_MAX): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max - 1), space = cut.lastIndexOf(' ')
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '') + '…'
}

export async function homeProof(): Promise<HomeProof> {
  const [counts] = await sql`select
      (select count(*) from shops where status = 'approved')::int as makers,
      (select count(*) from products p join shops s on s.id = p.shop_id where p.status = 'published' and s.status = 'approved')::int as listings,
      (select count(distinct upper(state)) from shops where status = 'approved' and coalesce(state, '') <> '')::int as states,
      (select count(*) from reviews where status = 'published')::int as review_count,
      (select round(avg(rating) * 10)::int from reviews where status = 'published') as average_tenths`
  const rows = await sql`select r.id, r.author_name, r.rating, r.body, r.created_at, p.slug as product_slug, p.title as product_title,
      p.images->>0 as product_image, s.slug as shop_slug, s.name as shop_name
    from reviews r join products p on p.id = r.product_id join shops s on s.id = r.shop_id
    where r.status = 'published' and r.vendor_order_id is not null and r.rating >= 4 and length(trim(coalesce(r.body, ''))) >= 20
      and p.status = 'published' and s.status = 'approved'
    order by r.created_at desc limit 3`
  return {
    makers: counts.makers, listings: counts.listings, states: counts.states, reviewCount: counts.review_count,
    // Tenths from the database, so the page shows one decimal without floating-point drift.
    averageRating: counts.average_tenths == null ? null : counts.average_tenths / 10,
    reviews: rows.map((r: any) => ({
      id: r.id, authorName: shortName(r.author_name) ?? '', rating: r.rating, body: clipQuote(r.body), createdAt: new Date(r.created_at).toISOString(),
      product: { slug: r.product_slug, title: r.product_title, image: r.product_image ?? null },
      shop: { slug: r.shop_slug, name: r.shop_name },
    })),
  }
}
