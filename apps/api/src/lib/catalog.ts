// Row → API shape mappers and catalog helpers.
import { US_STATES } from '@voxbazaar/shared'
import { sql, type Tx } from './db'
import { readStoreHours, storeHoursStatus } from './store-hours'

export const toShop = (s: any) => { const storeHours = readStoreHours(s.store_hours); return ({
  id: s.id, slug: s.slug, ownerId: s.owner_id, name: s.name, tagline: s.tagline, story: s.story, category: s.category, city: s.city, state: s.state,
  stateName: US_STATES[s.state] || s.state, brandColor: s.brand_color, logo: s.logo, cover: s.cover, instagram: s.instagram, website: s.website,
  status: s.status, statusReason: s.status_reason, founding: s.founding, featured: s.featured, shipping: s.shipping, policies: s.policies,
  verified: s.verification_status === 'verified', ratingAvg: s.rating_avg != null ? Number(s.rating_avg) : null, ratingCount: Number(s.rating_count || 0),
  productCount: s.product_count != null ? Number(s.product_count) : undefined, createdAt: s.created_at,
  storeHours, ...storeHoursStatus(storeHours),
}) }
export const publicShop = (s: any) => { const { ownerId, statusReason, ...rest } = toShop(s); return rest }

export const shopSummary = (s: any) => ({
  id: s.id, slug: s.slug, name: s.name, city: s.city, state: s.state, logo: s.logo, brandColor: s.brand_color, founding: s.founding,
  verified: s.verification_status === 'verified', pickup: !!s.shipping?.pickup, ratingAvg: s.rating_avg != null ? Number(s.rating_avg) : null, ratingCount: Number(s.rating_count || 0),
})

export const toProduct = (p: any) => ({
  id: p.id, slug: p.slug, shopId: p.shop_id, title: p.title, category: p.category, description: p.description, materials: p.materials,
  priceCents: p.price_cents, salePriceCents: p.sale_price_cents, stock: p.stock, tags: p.tags || [], images: p.images || [], videoUrl: p.video_url,
  variants: p.variants, personalization: p.personalization, processingDays: p.processing_days, weightOz: p.weight_oz != null ? Number(p.weight_oz) : null,
  dimensions: p.dimensions, status: p.status, moderationReason: p.moderation_reason, featured: p.featured,
  ratingAvg: p.rating_avg != null ? Number(p.rating_avg) : null, ratingCount: Number(p.rating_count || 0), createdAt: p.created_at, updatedAt: p.updated_at,
})

export const totalStock = (p: { stock: number | null; variants: any }) => {
  const opts = p.variants?.options || []
  if (opts.some((o: any) => o.stock != null)) return opts.reduce((a: number, o: any) => a + (o.stock ?? 0), 0)
  return p.stock
}
export const fromPrice = (p: any) => {
  const base = p.sale_price_cents ?? p.price_cents
  const opts = p.variants?.options || []
  return opts.some((o: any) => o.priceCents) ? Math.min(...opts.map((o: any) => o.priceCents ?? base)) : base
}
export const isFreeShipping = (p: any, shipping: any) => !!shipping && (shipping.flatRateCents === 0 || (shipping.freeOverCents != null && fromPrice(p) >= shipping.freeOverCents))

/** Product listing card shape (product row joined with shop columns prefixed s_). */
export function toListing(row: any) {
  const shop = {
    id: row.shop_id, slug: row.s_slug, name: row.s_name, city: row.s_city, state: row.s_state, logo: row.s_logo, brand_color: row.s_brand_color,
    founding: row.s_founding, shipping: row.s_shipping, verification_status: row.s_verification_status, rating_avg: row.s_rating_avg, rating_count: row.s_rating_count,
  }
  return { ...toProduct(row), fromPriceCents: fromPrice(row), hasPriceRange: !!row.variants?.options?.some((o: any) => o.priceCents), freeShipping: isFreeShipping(row, row.s_shipping), shop: shopSummary(shop) }
}

// Common SQL fragments
export const SHOP_COLUMNS = (tx: Tx = sql) => tx`
  s.*, v.status as verification_status,
  (select round(avg(r.rating)::numeric, 1) from reviews r where r.shop_id = s.id and r.status = 'published') as rating_avg,
  (select count(*) from reviews r where r.shop_id = s.id and r.status = 'published') as rating_count`

/**
 * The published-listing count behind `productCount`. The /makers page (/api/shops) and the Home maker cards
 * (/api/home) share this one expression, so a card always has the same number to show as the maker page has.
 */
export const SHOP_PRODUCT_COUNT = (tx: Tx = sql) =>
  tx`(select count(*) from products p where p.shop_id = s.id and p.status = 'published')::int as product_count`

export const LISTING_SELECT = (tx: Tx = sql) => tx`
  select p.*,
    (select round(avg(r.rating)::numeric, 1) from reviews r where r.product_id = p.id and r.status = 'published') as rating_avg,
    (select count(*) from reviews r where r.product_id = p.id and r.status = 'published') as rating_count,
    s.slug as s_slug, s.name as s_name, s.city as s_city, s.state as s_state, s.logo as s_logo, s.brand_color as s_brand_color,
    s.founding as s_founding, s.shipping as s_shipping, v.status as s_verification_status,
    (select round(avg(r.rating)::numeric, 1) from reviews r where r.shop_id = s.id and r.status = 'published') as s_rating_avg,
    (select count(*) from reviews r where r.shop_id = s.id and r.status = 'published') as s_rating_count
  from products p join shops s on s.id = p.shop_id left join verifications v on v.shop_id = s.id`
