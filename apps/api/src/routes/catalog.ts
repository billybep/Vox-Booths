import { US_STATES } from '@voxbazaar/shared'
import { Router, notFound, invalid } from '../lib/http'
import { sql, getSettings } from '../lib/db'
import { readStoreHours, storeHoursStatus, todayOrder } from '../lib/store-hours'
import { shopSummary } from '../lib/catalog'
import { LISTING_SELECT, SHOP_COLUMNS, SHOP_PRODUCT_COUNT, toListing, publicShop, toProduct, totalStock, isFreeShipping, fromPrice } from '../lib/catalog'
import { ok } from '../lib/http'
import { getSiteImages } from './site-images'
import { shopBazaarDays } from '../lib/shop-bazaar-days'
import { reviewPhotos } from '../lib/review-photos'
import { readFeaturedSchedule, activeFeatured, mergeFeatured } from '../lib/featured-schedule'

const LIVE = sql`p.status = 'published' and s.status = 'approved'`

export const toReview = (r: any) => ({ id: r.id, productId: r.product_id, productTitle: r.product_title, shopId: r.shop_id, authorName: r.author_name, rating: r.rating, body: r.body, reply: r.reply, createdAt: r.created_at,
  // WP8: photos (0019; [] before it) and the verified purchase flag. Every review is tied to a delivered vendor order.
  photos: reviewPhotos(r), verifiedPurchase: !!r.vendor_order_id })

export function catalogRoutes(r: Router) {
  r.get('/api/categories', async (ctx) => {
    ctx.cacheControl = 'no-cache'
    const rows = await sql`select c.*, (select count(*) from products p join shops s on s.id = p.shop_id where p.category = c.slug and ${LIVE})::int as product_count
      from categories c where c.active order by c.position, c.name`
    return rows.map((c: any) => ({ slug: c.slug, name: c.name, image: c.image, productCount: c.product_count }))
  })

  r.get('/api/products', async (ctx) => {
    const q = ctx.query
    const search = (q.get('q') || '').trim()
    const category = q.get('category'), state = q.get('state'), shop = q.get('shop')
    const tags = (q.get('tags') || '').split(',').filter(Boolean)
    const limit = Math.min(60, Math.max(1, Number(q.get('limit')) || 24)), page = Math.max(1, Number(q.get('page')) || 1)
    const ids = (q.get('ids') || '').split(',').filter(Boolean)
    // Optional price range in integer cents (inclusive), applied to fromPriceCents: the lowest price a buyer can pay.
    const cents = (name: string) => { const raw = q.get(name); return raw === null || raw === '' ? null : /^\d{1,8}$/.test(raw) && Number(raw) <= 10_000_000 ? Number(raw) : NaN }
    const minPrice = cents('minPriceCents'), maxPrice = cents('maxPriceCents')
    const priceErrors = [['minPriceCents', minPrice], ['maxPriceCents', maxPrice]].filter(([, v]) => Number.isNaN(v))
      .map(([field]) => ({ field: field as string, message: 'Enter a whole number of cents from 0 to 10000000' }))
    if (!priceErrors.length && minPrice != null && maxPrice != null && minPrice > maxPrice) priceErrors.push({ field: 'maxPriceCents', message: 'The maximum price must be at least the minimum price' })
    if (priceErrors.length) invalid(priceErrors)
    const rows = await sql`${LISTING_SELECT()} where ${LIVE}
      ${search ? sql`and (to_tsvector('english', p.title || ' ' || p.description || ' ' || p.materials) @@ plainto_tsquery('english', ${search}) or p.title ilike ${'%' + search + '%'} or s.name ilike ${'%' + search + '%'})` : sql``}
      ${category ? sql`and p.category = ${category}` : sql``}
      ${state ? sql`and s.state = ${state}` : sql``}
      ${shop ? sql`and s.slug = ${shop}` : sql``}
      ${ids.length ? sql`and p.slug in ${sql(ids)}` : sql``}`
    let items = rows.map(toListing)
    const tests: Record<string, (p: any) => boolean> = {
      personalized: (p) => !!p.personalization, 'made-to-order': (p) => p.stock == null && !p.variants?.options?.some((o: any) => o.stock != null),
      vintage: (p) => p.tags.includes('vintage'), pickup: (p) => p.shop.pickup, 'free-shipping': (p) => p.freeShipping,
      'on-sale': (p) => p.salePriceCents != null, 'in-stock': (p) => totalStock(p) !== 0,
    }
    for (const t of tags) if (tests[t]) items = items.filter(tests[t])
    if (minPrice != null) items = items.filter((p) => p.fromPriceCents >= minPrice)
    if (maxPrice != null) items = items.filter((p) => p.fromPriceCents <= maxPrice)
    const sort = q.get('sort') || 'newest'
    if (sort === 'price-asc') items.sort((a, b) => a.fromPriceCents - b.fromPriceCents)
    else if (sort === 'price-desc') items.sort((a, b) => b.fromPriceCents - a.fromPriceCents)
    else if (sort === 'rating') items.sort((a, b) => (b.ratingAvg ?? 0) - (a.ratingAvg ?? 0) || b.ratingCount - a.ratingCount)
    else items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return ok(items.slice((page - 1) * limit, page * limit), { total: items.length, page, limit })
  })

  r.get('/api/products/:slug', async (ctx) => {
    const [row] = await sql`${LISTING_SELECT()} where p.slug = ${ctx.params.slug} and ${LIVE}`
    if (!row) notFound('Product')
    const product = toListing(row)
    const [shopRow] = await sql`select ${SHOP_COLUMNS()} from shops s left join verifications v on v.shop_id = s.id where s.id = ${row.shop_id}`
    const more = (await sql`${LISTING_SELECT()} where ${LIVE} and p.shop_id = ${row.shop_id} and p.id <> ${row.id} order by p.created_at desc limit 4`).map(toListing)
    const similar = (await sql`${LISTING_SELECT()} where ${LIVE} and p.category = ${row.category} and p.shop_id <> ${row.shop_id} order by random() limit 4`).map(toListing)
    const reviews = (await sql`select * from reviews where product_id = ${row.id} and status = 'published' order by created_at desc limit 20`).map(toReview)
    return { product, shop: publicShop(shopRow), more, similar, reviews }
  })

  r.get('/api/shops', async (ctx) => {
    const state = ctx.query.get('state'), founding = ctx.query.get('founding'), search = (ctx.query.get('q') || '').trim()
    const rows = await sql`select ${SHOP_COLUMNS()}, ${SHOP_PRODUCT_COUNT()}
      from shops s left join verifications v on v.shop_id = s.id where s.status = 'approved'
      ${state ? sql`and s.state = ${state}` : sql``} ${founding === 'true' ? sql`and s.founding` : sql``}
      ${search ? sql`and (s.name ilike ${'%' + search + '%'} or s.category ilike ${'%' + search + '%'})` : sql``}
      order by s.featured desc, s.created_at`
    return rows.map(publicShop)
  })

  // Store hours today (migration 0017): approved shops whose makers have hours today, open booths first. The schedule is
  // read in code, so this route keeps answering (with an empty list) on a database that does not have the column yet.
  r.get('/api/store-hours/today', async () => {
    const now = new Date()
    const rows = await sql`select ${SHOP_COLUMNS()} from shops s left join verifications v on v.shop_id = s.id where s.status = 'approved'`
    return rows.map((s: any) => ({ s, hours: readStoreHours(s.store_hours) }))
      .map(({ s, hours }) => ({ s, hours, status: storeHoursStatus(hours, now) }))
      .filter(({ status }) => status.hoursToday)
      .sort((a, b) => todayOrder(a.hours, now) - todayOrder(b.hours, now))
      .slice(0, 12)
      .map(({ s, status }) => ({ shop: shopSummary(s), ...status }))
  })

  r.get('/api/shops/:slug', async (ctx) => {
    const [s] = await sql`select ${SHOP_COLUMNS()} from shops s left join verifications v on v.shop_id = s.id where s.slug = ${ctx.params.slug} and s.status = 'approved'`
    if (!s) notFound('Shop')
    const products = (await sql`${LISTING_SELECT()} where ${LIVE} and p.shop_id = ${s.id} order by p.created_at desc`).map(toListing)
    const reviews = (await sql`select r.*, p.title as product_title from reviews r join products p on p.id = r.product_id where r.shop_id = ${s.id} and r.status = 'published' order by r.created_at desc limit 20`).map(toReview)
    const bazaarDays = await shopBazaarDays(sql as any, s.id)
    return { shop: { ...publicShop(s), productCount: products.length }, products, reviews, bazaarDays }
  })

  // Home page content managed in Marketplace Admin → Settings.
  // Marketplace Admin can change these at any time, so browsers and CDNs must check back on every load (no-cache).
  r.get('/api/home', async (ctx) => {
    ctx.cacheControl = 'no-cache'
    const st = await getSettings()
    const schedule = readFeaturedSchedule((st as any).featuredSchedule), now = Date.now()
    const shopIds = activeFeatured(schedule, 'shop', now), productIds = activeFeatured(schedule, 'product', now)
    const standingShops = st.featuredShopIds.length
      ? (await sql`select ${SHOP_COLUMNS()}, ${SHOP_PRODUCT_COUNT()} from shops s left join verifications v on v.shop_id = s.id where s.status = 'approved' and s.id in ${sql(st.featuredShopIds)}`).map(publicShop)
      : (await sql`select ${SHOP_COLUMNS()}, ${SHOP_PRODUCT_COUNT()} from shops s left join verifications v on v.shop_id = s.id where s.status = 'approved' and (s.featured or s.founding) order by s.created_at limit 6`).map(publicShop)
    const standingProducts = st.featuredProductIds.length
      ? (await sql`${LISTING_SELECT()} where ${LIVE} and p.id in ${sql(st.featuredProductIds)}`).map(toListing) : []
    // Scheduled slots that are running now come first (lib/featured-schedule.ts); only approved shops and live listings.
    const scheduledShops = shopIds.length ? (await sql`select ${SHOP_COLUMNS()}, ${SHOP_PRODUCT_COUNT()} from shops s left join verifications v on v.shop_id = s.id where s.status = 'approved' and s.id in ${sql(shopIds)}`).map(publicShop) : []
    const scheduledProducts = productIds.length ? (await sql`${LISTING_SELECT()} where ${LIVE} and p.id in ${sql(productIds)}`).map(toListing) : []
    const featuredShops = mergeFeatured(shopIds, scheduledShops, standingShops)
    const featuredProducts = mergeFeatured(productIds, scheduledProducts, standingProducts)
    return { banner: st.homeBanner, featuredShops, featuredProducts, states: US_STATES, images: await getSiteImages() }
  })
}

export { toProduct, isFreeShipping, fromPrice }
