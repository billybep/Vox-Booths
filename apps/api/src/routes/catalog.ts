import { US_STATES } from '@voxbazaar/shared'
import { Router, notFound, invalid } from '../lib/http'
import { sql, getSettings } from '../lib/db'
import { readStoreHours, storeHoursStatus, todayOrder } from '../lib/store-hours'
import { shopSummary } from '../lib/catalog'
import { LISTING_SELECT, SHOP_COLUMNS, SHOP_PRODUCT_COUNT, toListing, publicShop, toProduct, totalStock, isFreeShipping, fromPrice } from '../lib/catalog'
import { ok } from '../lib/http'
import { buildVocabulary, didYouMean, relevance, words } from '../lib/search'
import { getSiteImages } from './site-images'
import { shopBazaarDays } from '../lib/shop-bazaar-days'
import { reviewPhotos } from '../lib/review-photos'
import { readFeaturedSchedule, activeFeatured, mergeFeatured } from '../lib/featured-schedule'
import { homeProof } from '../lib/home-proof'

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
    const fetchRows = (search: string) => sql`${LISTING_SELECT()} where ${LIVE}
      ${search ? sql`and (to_tsvector('english', p.title || ' ' || p.description || ' ' || p.materials) @@ plainto_tsquery('english', ${search}) or p.title ilike ${'%' + search + '%'} or s.name ilike ${'%' + search + '%'})` : sql``}
      ${category ? sql`and p.category = ${category}` : sql``}
      ${state ? sql`and s.state = ${state}` : sql``}
      ${shop ? sql`and s.slug = ${shop}` : sql``}
      ${ids.length ? sql`and p.slug in ${sql(ids)}` : sql``}`
    let rows = await fetchRows(search), searchedFor = search, didYouMeanText: string | null = null
    // Typo tolerance: no match for the words typed, so retry once with the closest words from live listings.
    if (search && !rows.length && words(search).length) {
      const live = (await sql`${LISTING_SELECT()} where ${LIVE}`).map(toListing)
      const corrected = didYouMean(search, buildVocabulary(live.flatMap((p: any) => [p.title, ...(p.tags || []), p.shop?.name || '', p.category || ''])))
      if (corrected) { const retry = await fetchRows(corrected); if (retry.length) { rows = retry; didYouMeanText = corrected; searchedFor = corrected } }
    }
    let items = rows.map(toListing)
    const tests: Record<string, (p: any) => boolean> = {
      personalized: (p) => !!p.personalization, 'made-to-order': (p) => p.stock == null && !p.variants?.options?.some((o: any) => o.stock != null),
      vintage: (p) => p.tags.includes('vintage'), pickup: (p) => p.shop.pickup, 'free-shipping': (p) => p.freeShipping,
      'on-sale': (p) => p.salePriceCents != null, 'in-stock': (p) => totalStock(p) !== 0,
    }
    for (const t of tags) if (tests[t]) items = items.filter(tests[t])
    if (minPrice != null) items = items.filter((p) => p.fromPriceCents >= minPrice)
    if (maxPrice != null) items = items.filter((p) => p.fromPriceCents <= maxPrice)
    // A search with no chosen order lists the best matches first; 'relevance' asks for that explicitly.
    const sort = q.get('sort') || (search ? 'relevance' : 'newest')
    if (sort === 'relevance' && searchedFor) items = items.map((p, i) => [p, relevance(p, searchedFor), i] as const).sort((a, b) => b[1] - a[1] || String(b[0].createdAt).localeCompare(String(a[0].createdAt)) || a[2] - b[2]).map(([p]) => p)
    else if (sort === 'price-asc') items.sort((a, b) => a.fromPriceCents - b.fromPriceCents)
    else if (sort === 'price-desc') items.sort((a, b) => b.fromPriceCents - a.fromPriceCents)
    else if (sort === 'rating') items.sort((a, b) => (b.ratingAvg ?? 0) - (a.ratingAvg ?? 0) || b.ratingCount - a.ratingCount)
    else items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return ok(items.slice((page - 1) * limit, page * limit), { total: items.length, page, limit, ...(search ? { didYouMean: didYouMeanText } : {}) })
  })

  // Type-ahead suggestions for the header search: a few products, shops and categories whose names contain the words.
  r.get('/api/search/suggest', async (ctx) => {
    const raw = (ctx.query.get('q') || '').trim().slice(0, 60)
    const empty = { query: raw, products: [], shops: [], categories: [] }
    if (raw.length < 2) return empty
    const like = '%' + raw.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
    const [products, shops, categories] = await Promise.all([
      sql`${LISTING_SELECT()} where ${LIVE} and (p.title ilike ${like} or exists (select 1 from unnest(p.tags) t where t ilike ${like})) order by p.created_at desc limit 20`,
      sql`select s.slug, s.name, s.city, s.state, s.logo from shops s where s.status = 'approved' and s.name ilike ${like} order by s.name limit 3`,
      sql`select slug, name from categories where active and name ilike ${like} order by position, name limit 3`,
    ])
    const top = products.map(toListing).map((p: any) => [p, relevance(p, raw)] as const).sort((a, b) => b[1] - a[1]).slice(0, 5)
    return { query: raw, products: top.map(([p]) => ({ slug: p.slug, title: p.title, image: p.images?.[0] || '', fromPriceCents: p.fromPriceCents, shopName: p.shop?.name || '' })),
      shops: shops.map((s: any) => ({ slug: s.slug, name: s.name, city: s.city, state: s.state, logo: s.logo || '' })),
      categories: categories.map((c: any) => ({ slug: c.slug, name: c.name })) }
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
    // proof: real counts and the newest verified reviews for the home page's "Loved by buyers" band (lib/home-proof.ts).
    return { banner: st.homeBanner, featuredShops, featuredProducts, states: US_STATES, images: await getSiteImages(), proof: await homeProof() }
  })
}

export { toProduct, isFreeShipping, fromPrice }
