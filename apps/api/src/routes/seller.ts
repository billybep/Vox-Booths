import { sellerMoney, transfersFor } from '../lib/seller-money'
import { createShippingStore, type ShipmentRow } from '../lib/shipping-store'
import { shipmentDto } from './labels'
import { startConnectOnboarding, refreshConnectStatus } from '../lib/connect-onboarding'
import { US_STATES, slugify, isEmail, isStrongPassword, isZip, RESERVED_SLUGS, VENDOR_ORDER_FLOW, OPEN_VENDOR_STATUSES, formatCents, cityLooksLikeState, CITY_NOT_STATE_MESSAGE } from '@voxbazaar/shared'
import { Router, fail, invalid, notFound } from '../lib/http'
import { sql, uid, audit, textArray, getSettings } from '../lib/db'
import { currentUser, requireSeller, hashPassword, publicUser, signAccess, currentSessionId } from '../lib/auth'
import { toShop, toProduct } from '../lib/catalog'
import { env } from '../lib/env'
import { sessionResponse } from './auth'
import { sendMail, mailLayout } from '../lib/services'
import { toVendorOrder } from './orders'
import { toReview } from './catalog'
import { SqlPaymentTransaction } from '../lib/payment-store'
import { enqueueSellerTransfer, processSellerTransfer } from '../lib/transfers'
import { assertFulfillablePayment, checkoutPaymentMode } from '../lib/payment-policy'
import { callContract } from '../lib/database-contract'
import type { ContractErrors } from '../lib/database-errors'
import { mail } from '../lib/mail-templates'

const SELLER_APPLICATION_ERRORS: ContractErrors = {
  '23505:': { status: 409, code: 'ACCOUNT_CONFLICT', message: 'An account or shop with those details already exists.' },
  '42501:VBX_LOCKED': { status: 429, code: 'RATE_LIMITED', message: 'Too many attempts. Please wait before trying again.' },
  '42501:VBX_FORBIDDEN': { status: 403, code: 'FORBIDDEN', message: 'This account cannot open a shop.' },
  '23514:VBX_NOT_ELIGIBLE': { status: 409, code: 'ACCOUNT_CONFLICT', message: 'This account already has a shop or staff role.' },
}
const SUBMIT_VERIFICATION_ERRORS: ContractErrors = {
  '42501:VBX_FORBIDDEN': { status: 403, code: 'FORBIDDEN', message: 'This shop cannot submit verification.' },
  '22023:VBX_INVALID': { status: 422, code: 'VALIDATION_ERROR', field: 'data', message: 'Check your verification details.' },
  'P0002:VBX_NOT_FOUND': { status: 404, code: 'NOT_FOUND', message: 'Verification not found' },
  '55000:VBX_ALREADY_VERIFIED': { status: 409, code: 'CONFLICT', message: 'Your details are already verified. Contact support to change verified details.' },
}
import { refundVendorOrderService } from '../lib/refunds'
import { isAllowedMediaUrl } from '../lib/media-check'
import { readStoreHours, storeHoursStatus, validateStoreHours } from '../lib/store-hours'
import { buyerCounts, dashboardExtras } from '../lib/seller-onboarding'
import { publishPhotoProblem } from '../lib/listing-rules'
import { applicationDetails } from '../lib/seller-signup'
import { subscriptionServiceForWebhooks } from './subscriptions'
import { salesInsights } from '../lib/analytics'
import { read } from './shipping'

// The updatedAt format this API returns (Date.toISOString), required on product updates.
const API_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const cleanUrl = (v: unknown) => { const s = String(v || '').trim(); return !s || /^https:\/\/[^\s]+$/.test(s) ? s : null }

export function sellerRoutes(r: Router) {
  r.post('/api/seller/applications', async (ctx) => {
    const { shopName, fullName, email, password } = ctx.body || {}
    const details: any[] = [], name = String(shopName || '').trim(), slug = slugify(name)
    if (name.length < 3) details.push({ field: 'shopName', message: 'Shop name must be at least 3 characters' })
    if (RESERVED_SLUGS.includes(slug)) details.push({ field: 'shopName', message: 'Choose a different shop name' })
    else if ((await sql`select 1 from shops where slug = ${slug}`).length) details.push({ field: 'shopName', message: 'This shop name is already taken' })
    // What they make, city and state are optional here (lib/seller-signup.ts); added later in Booth settings.
    const extra = applicationDetails(ctx.body)
    const { category, city, state } = extra
    details.push(...extra.details)
    let user = await currentUser(ctx)
    const e = String(email || '').trim().toLowerCase()
    if (!user) {
      if (!String(fullName || '').trim()) details.push({ field: 'fullName', message: 'Enter your name' })
      if (!isEmail(e)) details.push({ field: 'email', message: 'Enter a valid email' })
      else if ((await sql`select 1 from users where email = ${e}`).length) details.push({ field: 'email', message: 'An account with this email exists. Sign in first.' })
      if (!isStrongPassword(password)) details.push({ field: 'password', message: 'At least 8 characters with a letter and a number' })
    } else if (user.role !== 'buyer') details.push({ field: 'email', message: 'This account already has a shop or staff role.' })
    if (details.length) invalid(details)
    const settings = await getSettings()
    let newRefresh: string | undefined
    const existingSid = user ? await currentSessionId(ctx) : undefined
    // Redacted (R2 A1): a failing-row DETAIL here would contain the new password hash, so the raw error is never logged.
    const out = await callContract('seller_application_error', SELLER_APPLICATION_ERRORS, () => sql.begin(async (tx) => {
      let userId = user?.id
      if (!userId) { userId = uid('usr'); const passwordHash=await hashPassword(password); await tx`insert into users(id,email,password_hash,full_name) values(${userId},${e},${passwordHash},${String(fullName).trim()})`; const [created]=await tx`select * from issue_verified_login(${userId},${passwordHash})`; newRefresh=created.refresh_token }
      const [{ n }] = await tx`select count(*)::int as n from shops where founding`
      const shopId = uid('shp')
      await tx`insert into shops (id, slug, owner_id, name, category, city, state, founding) values (${shopId}, ${slug}, ${userId}, ${name}, ${category}, ${city}, ${state}, ${n < settings.foundingQuota})`
      await tx`insert into verifications (shop_id) values (${shopId})`
      await tx`insert into payout_accounts (shop_id) values (${shopId})`
      await tx`select become_seller(${userId}, ${shopId})`
      const [u] = await tx`select * from users where id = ${userId}`
      await audit(u.email, `Seller application: ${name}`, tx)
      return u
    }))
    sendMail(out.email, ...mail.sellerWelcome(name))
    if (newRefresh) return sessionResponse(ctx, out, newRefresh)
    // An authenticated buyer keeps the same revocable session; native clients retain their stored refresh token.
    return { user: publicUser(out), accessToken: await signAccess(out.id, existingSid!) }
  })

  r.get('/api/seller/dashboard', async (ctx) => {
    const { shop } = await requireSeller(ctx)
    const vos = await sql`select vo.*, o.created_at as order_created, o.email as order_email from vendor_orders vo join orders o on o.id = vo.order_id
      where vo.shop_id = ${shop.id} and o.payment->>'status' = 'paid' order by vo.created_at desc`
    const products = await sql`select * from products where shop_id = ${shop.id}`
    const [verification] = await sql`select status from verifications where shop_id = ${shop.id}`
    const [payout] = await sql`select status from payout_accounts where shop_id = ${shop.id}`
    const [{ unread }] = await sql`select count(*)::int as unread from threads where shop_id = ${shop.id} and messages->-1->>'from' = 'buyer'`
    const [rating] = await sql`select round(avg(rating)::numeric,1) as avg, count(*)::int as n from reviews where shop_id = ${shop.id} and status = 'published'`
    const live = vos.filter((v: any) => !['cancelled', 'refunded'].includes(v.status))
    const lowStock = products.flatMap((p: any) => {
      const opts = p.variants?.options?.filter((o: any) => o.stock != null && o.stock <= 3) || []
      if (opts.length) return opts.map((o: any) => ({ id: p.id, title: `${p.title} (${o.label})`, stock: o.stock }))
      return p.stock != null && p.stock <= 3 ? [{ id: p.id, title: p.title, stock: p.stock }] : []
    })
    // The plan step only exists while Premium Booth is offered (Stripe and STRIPE_PREMIUM_PRICE_ID set); see lib/subscriptions.ts.
    const subs = await subscriptionServiceForWebhooks()
    const plan = subs.available() ? await read(() => subs.status(shop.id), null) : null
    const { onboarding, today, followers } = await dashboardExtras(sql as any, shop, products, verification?.status, payout?.status, new Date(),
      plan ? { available: plan.available, chosen: plan.chosen } : undefined)
    return {
      onboarding, today,
      audience: { followers: followers?.total ?? null, newFollowers30d: followers?.new30d ?? null, ...buyerCounts(live.map((v: any) => String(v.order_email || ''))) },
      shop: toShop(shop), verification: verification || { status: 'not_started' }, payouts: { status: payout?.status || 'not_connected' },
      stats: { products: products.length, published: products.filter((p: any) => p.status === 'published').length, openOrders: vos.filter((v: any) => OPEN_VENDOR_STATUSES.includes(v.status)).length,
        salesCents: live.reduce((a: number, v: any) => a + v.subtotal_cents, 0), payoutCents: live.reduce((a: number, v: any) => a + v.payout_cents, 0),
        ratingAvg: rating.avg != null ? Number(rating.avg) : null, ratingCount: rating.n },
      // Sales insights (lib/analytics.ts): last 8 weeks, last 30 days vs the 30 before, top products. Additive.
      insights: salesInsights(live, new Date()),
      lowStock, recentOrders: vos.slice(0, 5).map((v: any) => toVendorOrder(v)), unreadThreads: unread,
    }
  })

  r.get('/api/seller/shop', async (ctx) => { const { shop } = await requireSeller(ctx); return toShop(shop) })

  r.put('/api/seller/shop', async (ctx) => {
    const { shop, user } = await requireSeller(ctx, 'shop')
    const b = ctx.body || {}, details: any[] = []
    const slug = slugify(b.slug ?? shop.slug)
    if (!String(b.name ?? shop.name).trim()) details.push({ field: 'name', message: 'Shop name is required' })
    if (slug.length < 3 || slug.length > 50) details.push({ field: 'slug', message: 'Shop URL must be 3–50 characters' })
    if (RESERVED_SLUGS.includes(slug)) details.push({ field: 'slug', message: 'This shop URL is reserved' })
    else if ((await sql`select 1 from shops where slug = ${slug} and id <> ${shop.id}`).length) details.push({ field: 'slug', message: 'This shop URL is already taken' })
    if (b.state && !US_STATES[b.state]) details.push({ field: 'state', message: 'Choose a US state' })
    if (b.city !== undefined && cityLooksLikeState(b.city)) details.push({ field: 'city', message: CITY_NOT_STATE_MESSAGE })
    if (b.brandColor && !/^#[0-9a-fA-F]{6}$/.test(b.brandColor)) details.push({ field: 'brandColor', message: 'Use a hex color like #1B63E0' })
    const instagram = cleanUrl(b.instagram ?? shop.instagram), website = cleanUrl(b.website ?? shop.website)
    if (instagram === null) details.push({ field: 'instagram', message: 'Use a full https:// link' })
    if (website === null) details.push({ field: 'website', message: 'Use a full https:// link' })
    if (details.length) invalid(details)
    const v = (k: string, col: string) => (b[k] !== undefined ? String(b[k]).slice(0, k === 'story' ? 1400 : 300) : shop[col])
    const [s] = await sql`update shops set slug = ${slug}, name = ${v('name', 'name').trim()}, tagline = ${v('tagline', 'tagline')}, story = ${v('story', 'story')},
      category = ${v('category', 'category')}, city = ${v('city', 'city')}, state = ${b.state || shop.state}, brand_color = ${b.brandColor || shop.brand_color},
      logo = ${v('logo', 'logo')}, cover = ${v('cover', 'cover')}, instagram = ${instagram}, website = ${website},
      policies = ${{ ...shop.policies, ...(b.policies || {}) }} where id = ${shop.id} returning *`
    await audit(user.email, `Shop profile updated: ${s.name}`)
    return toShop(s)
  })

  r.get('/api/seller/products', async (ctx) => {
    const { shop } = await requireSeller(ctx)
    return (await sql`select * from products where shop_id = ${shop.id} order by created_at desc`).map(toProduct)
  })
  r.get('/api/seller/products/:id', async (ctx) => {
    const { shop } = await requireSeller(ctx)
    const [p] = await sql`select * from products where id = ${ctx.params.id} and shop_id = ${shop.id}`
    return p ? toProduct(p) : notFound('Product')
  })

  const saveProduct = async (ctx: any, id?: string) => {
    const { shop, user } = await requireSeller(ctx, 'listings')
    const b = ctx.body || {}, details: any[] = []
    const base = id ? (await sql`select * from products where id = ${id} and shop_id = ${shop.id}`)[0] : null
    if (id && !base) notFound('Product')
    if (base?.status === 'removed') fail(409, 'REMOVED', 'This listing was removed by VoxBooths. Contact support to appeal.')
    const title = String(b.title || '').trim()
    if (!title || title.length > 140) details.push({ field: 'title', message: 'Title is required (max 140 characters)' })
    if (!(await sql`select 1 from categories where slug = ${String(b.category || '')} and active`).length) details.push({ field: 'category', message: 'Choose a category' })
    if (!Number.isInteger(b.priceCents) || b.priceCents < 100 || b.priceCents > 10_000_000) details.push({ field: 'priceCents', message: 'Price must be between $1.00 and $100,000' })
    if (b.salePriceCents != null && (!Number.isInteger(b.salePriceCents) || b.salePriceCents >= b.priceCents || b.salePriceCents < 100)) details.push({ field: 'salePriceCents', message: 'Sale price must be lower than the regular price' })
    // Listing media must be our own uploads or on the MEDIA_URL_ALLOWLIST. A URL already on this listing stays allowed.
    const mediaRules = { publicUrl: env.publicUrl, s3PublicBaseUrl: env.s3?.publicBaseUrl, allowlist: env.mediaUrlAllowlist }
    const allowedMedia = (x: unknown) => isAllowedMediaUrl(x, mediaRules) || (!!base && (base.images || []).includes(x)) || (!!base && !!x && x === base.video_url)
    const images = (Array.isArray(b.images) ? b.images : []).filter((x: unknown) => typeof x === 'string' && x.trim()).slice(0, 8)
    if (!images.length) details.push({ field: 'images', message: 'Add at least one photo' })
    else if (!images.every(allowedMedia)) details.push({ field: 'images', message: 'Upload your photos to VoxBooths; links to other sites can’t be used' })
    const photoProblem = publishPhotoProblem(b.status === 'published' ? 'published' : 'draft', images.length, base)
    if (photoProblem) details.push({ field: 'images', message: photoProblem })
    if (b.videoUrl && !allowedMedia(b.videoUrl)) details.push({ field: 'videoUrl', message: 'Upload your video to VoxBooths; links to other sites can’t be used' })
    let variants: { name: string; options: { label: string; priceCents?: number; stock?: number }[] } | null = null
    if (b.variants?.options?.length) {
      const opts = b.variants.options.filter((o: any) => String(o.label || '').trim()).map((o: any) => ({
        label: String(o.label).trim().slice(0, 40),
        ...(o.priceCents != null && o.priceCents !== '' ? { priceCents: Number(o.priceCents) } : {}),
        ...(o.stock != null && o.stock !== '' && !b.madeToOrder ? { stock: Math.max(0, Math.floor(Number(o.stock))) } : {}),
      }))
      if (new Set(opts.map((o: any) => o.label)).size !== opts.length) details.push({ field: 'variants', message: 'Option names must be unique' })
      if (opts.some((o: any) => o.priceCents != null && (!Number.isInteger(o.priceCents) || o.priceCents < 100))) details.push({ field: 'variants', message: 'Option prices must be at least $1.00' })
      if (opts.length) variants = { name: String(b.variants.name || 'Option').trim().slice(0, 30), options: opts }
    }
    const perOptionStock = !!variants?.options.some((o: any) => o.stock != null)
    if (!b.madeToOrder && !perOptionStock && !(Number.isInteger(b.stock) && b.stock >= 0)) details.push({ field: 'stock', message: 'Enter the quantity in stock' })
    // Optimistic concurrency (D7): every update must send back the updatedAt of the listing it was based on, exactly as
    // this API returned it, so a sale or another edit in between can never be overwritten with stale stock.
    const expected = base && typeof b.updatedAt === 'string' && API_TIMESTAMP.test(b.updatedAt) ? new Date(b.updatedAt) : null
    if (base && (!expected || Number.isNaN(expected.getTime()))) details.push({ field: 'updatedAt', message: 'Reload the listing, then save again. Updates must include the listing’s updatedAt.' })
    const pd = b.processingDays
    if (pd && !(Array.isArray(pd) && pd[0] >= 1 && pd[1] >= pd[0] && pd[1] <= 60)) details.push({ field: 'processingDays', message: 'Enter a valid range in business days' })
    if (details.length) invalid(details)
    const personalization = b.personalization ? { label: String(b.personalization.label || 'Personalization').slice(0, 120), maxLength: Math.max(1, Math.min(200, Number(b.personalization.maxLength) || 20)), required: !!b.personalization.required } : null
    const tags = ['handmade', b.madeToOrder && 'made-to-order', b.vintage && 'vintage', personalization && 'personalized'].filter(Boolean) as string[]
    const stock = b.madeToOrder || perOptionStock ? null : b.stock
    const status = b.status === 'published' ? 'published' : 'draft'
    let slug = base?.slug
    if (!slug) { slug = slugify(title) || 'item'; if ((await sql`select 1 from products where slug = ${slug}`).length) slug += '-' + Math.random().toString(36).slice(2, 6) }
    const vals = { title, category: b.category, description: String(b.description || '').slice(0, 5000), materials: String(b.materials || '').slice(0, 300) }
    const [row] = base
      ? await sql`update products set title = ${vals.title}, category = ${vals.category}, description = ${vals.description}, materials = ${vals.materials},
          price_cents = ${b.priceCents}, sale_price_cents = ${b.salePriceCents ?? null}, stock = ${stock}, tags = ${textArray(tags)}::text[], images = ${images},
          video_url = ${String(b.videoUrl || '')}, variants = ${variants}, personalization = ${personalization}, processing_days = ${pd || null},
          weight_oz = ${b.weightOz ?? null}, dimensions = ${String(b.dimensions || '').slice(0, 80)}, status = ${status}, updated_at = now()
          where id = ${base.id} and shop_id = ${shop.id} and status <> 'removed'
          and date_trunc('milliseconds', updated_at) = ${expected} returning *`
      : await sql`insert into products (id, slug, shop_id, title, category, description, materials, price_cents, sale_price_cents, stock, tags, images, video_url,
          variants, personalization, processing_days, weight_oz, dimensions, status)
          values (${uid('prd')}, ${slug}, ${shop.id}, ${vals.title}, ${vals.category}, ${vals.description}, ${vals.materials}, ${b.priceCents}, ${b.salePriceCents ?? null},
            ${stock}, ${textArray(tags)}::text[], ${images}, ${String(b.videoUrl || '')}, ${variants}, ${personalization}, ${pd || null}, ${b.weightOz ?? null},
            ${String(b.dimensions || '').slice(0, 80)}, ${status}) returning *`
    if (!row) {
      // Nothing matched: the listing was removed by VoxBooths, or changed since this client loaded it.
      const [current] = await sql`select status from products where id = ${base.id}`
      if (current?.status === 'removed') fail(409, 'REMOVED', 'This listing was removed by VoxBooths. Contact support to appeal.')
      fail(409, 'PRODUCT_CHANGED', 'This listing changed since you opened it, for example an item sold. Reload it to see the current stock, then save again.')
    }
    await audit(user.email, `Product ${base ? 'updated' : 'created'}: ${title}`)
    return toProduct(row)
  }
  r.post('/api/seller/products', (ctx) => saveProduct(ctx))
  r.put('/api/seller/products/:id', (ctx) => saveProduct(ctx, ctx.params.id))
  r.delete('/api/seller/products/:id', async (ctx) => {
    const { shop, user } = await requireSeller(ctx, 'listings')
    return sql.begin(async (tx) => {
      // Serialize with staff moderation and checkout; the check and mutation share one row lock.
      const [product] = await tx`select id, status from products where id = ${ctx.params.id} and shop_id = ${shop.id} for update`
      if (!product) notFound('Product')
      if (product.status === 'removed') fail(409, 'REMOVED', 'This listing was removed by VoxBooths. Contact support to appeal.')
      const [hasOrders] = await tx`select 1 from vendor_orders where shop_id = ${shop.id} and items @> ${[{ productId: ctx.params.id }]}::jsonb limit 1`
      if (hasOrders) {
        await tx`update products set status = 'draft', updated_at = now() where id = ${product.id} and shop_id = ${shop.id}`
        await audit(user.email, `Product archived: ${product.id}`, tx)
        return { deleted: false, archived: true }
      }
      await tx`delete from products where id = ${product.id} and shop_id = ${shop.id}`
      await audit(user.email, `Product deleted: ${product.id}`, tx)
      return { deleted: true }
    })
  })

  r.get('/api/seller/orders', async (ctx) => {
    const { shop } = await requireSeller(ctx)
    const rows = await sql`select vo.*, o.contact, o.email, o.address, o.created_at as order_created from vendor_orders vo join orders o on o.id = vo.order_id
      where vo.shop_id = ${shop.id} and o.payment->>'status' = 'paid' order by vo.created_at desc`
    // Shipping labels (migration 0022): the label that is not voided, and its cost (deducted from the transfer).
    const shipments = await createShippingStore(sql as any).activeShipments(shop.id, rows.map((v: any) => v.id))
      .catch((e: any) => { if (e?.errno === '42P01' || e?.code === '42P01') return []; throw e })
    const byOrder = new Map<string, ShipmentRow>(shipments.map((s: ShipmentRow) => [s.vendor_order_id, s] as const))
    return rows.map((v: any) => ({ ...toVendorOrder(v), labelCostCents: v.label_cost_cents ?? 0, shipment: shipmentDto(byOrder.get(v.id)),
      buyer: { name: v.contact.fullName, email: v.email, phone: v.contact.phone },
      shipTo: v.delivery === 'ship' && v.address?.line1 ? { name: v.contact.fullName, ...v.address } : null }))
  })

  r.patch('/api/seller/orders/:id', async (ctx) => {
    const { shop, user } = await requireSeller(ctx, 'fulfillment')
    const { status, carrier, tracking } = ctx.body || {}
    if (status === 'cancelled') {
      const [ref] = await sql`select order_id from vendor_orders where id = ${ctx.params.id} and shop_id = ${shop.id}`
      if (!ref) notFound('Order')
      // The shop order is cancelled and its stock restored only once the buyer's refund is confirmed (lib/refunds.ts).
      const done = await refundVendorOrderService({ orderId: ref.order_id, vendorOrderId: ctx.params.id, shopId: shop.id, kind: 'seller_cancel', reason: 'Cancelled by seller', actor: user.email })
      if (done.outcome === 'refunded' && done.buyerEmail) sendMail(done.buyerEmail, ...mail.orderCancelled(shop.name, done.vendorOrder.id, done.amountCents))
      return toVendorOrder(done.vendorOrder)
    }
    const out = await sql.begin(async (tx) => {
      const [ref] = await tx`select order_id from vendor_orders where id = ${ctx.params.id} and shop_id = ${shop.id}`
      if (!ref) notFound('Order')
      const financial = new SqlPaymentTransaction(tx)
      const parent = await financial.lockOrder(ref.order_id)
      const vendor = await financial.lockVendorOrder(ctx.params.id)
      if (!parent || !vendor || vendor.shop_id !== shop.id || vendor.order_id !== parent.id) notFound('Order')
      const vo = { ...vendor, payment: parent.payment, email: parent.email }
      assertFulfillablePayment(vo.payment)
      let next = vo.status, history = vo.history
      const c = carrier !== undefined ? String(carrier).slice(0, 20) : vo.carrier, t = tracking !== undefined ? String(tracking).trim().slice(0, 60) : vo.tracking
      if (status && status !== vo.status) {
        if (!(VENDOR_ORDER_FLOW[vo.status] || []).includes(status)) fail(409, 'INVALID_TRANSITION', `This order can’t be changed from ${vo.status} to ${status}.`)
        if (status === 'shipped' && !(c && t)) invalid([{ field: 'tracking', message: 'Add carrier and tracking number before marking as shipped' }])
        next = status; history = [...history, { status, at: new Date().toISOString() }]
      }
      const [row] = await tx`update vendor_orders set status = ${next}, carrier = ${c}, tracking = ${t}, history = ${history} where id = ${vo.id} returning *`
      if (next !== vo.status && ['delivered','picked_up'].includes(next)) await enqueueSellerTransfer(financial, row, vo.payment)
      await audit(user.email, `Order ${row.id} -> ${row.status}`, tx)
      return { row, before: vo, statusChanged: next !== vo.status }
    })
    const vo = out.row
    if (out.statusChanged && status === 'shipped') sendMail(out.before.email, ...mail.shipped(shop.name, vo.carrier, vo.tracking))
    if (out.statusChanged && status === 'ready_for_pickup') sendMail(out.before.email, ...mail.readyForPickup(shop.name))
    if (['delivered','picked_up'].includes(vo.status) && out.before.payment.provider === 'stripe') await processSellerTransfer(vo.id)
    return toVendorOrder(vo)
  })

  r.get('/api/seller/shipping', async (ctx) => (await requireSeller(ctx)).shop.shipping)
  r.put('/api/seller/shipping', async (ctx) => {
    const { shop, user } = await requireSeller(ctx, 'shop')
    const b = ctx.body || {}, details: any[] = []
    if (!Number.isInteger(b.flatRateCents) || b.flatRateCents < 0 || b.flatRateCents > 100000) details.push({ field: 'flatRateCents', message: 'Enter a shipping rate' })
    if (b.freeOverCents != null && (!Number.isInteger(b.freeOverCents) || b.freeOverCents < 0)) details.push({ field: 'freeOverCents', message: 'Enter a valid amount' })
    const [a, z] = b.processingDays || []
    if (!(a >= 1 && z >= a && z <= 60)) details.push({ field: 'processingDays', message: 'Enter a valid processing range' })
    if (details.length) invalid(details)
    // The live-rates keys (routes/shipping.ts) live in the same JSON; this form never changes them.
    const keep = Object.fromEntries(['liveRates', 'defaultParcelPresetId'].filter((k) => shop.shipping && k in shop.shipping).map((k) => [k, shop.shipping[k]]))
    const shipping = { ...keep, flatRateCents: b.flatRateCents, freeOverCents: b.freeOverCents ?? null, pickup: !!b.pickup, processingDays: [a, z] }
    await sql`update shops set shipping = ${shipping} where id = ${shop.id}`
    await audit(user.email, 'Shipping settings updated')
    return shipping
  })

  // Live store hours (migration 0017): the seller's own weekly schedule. Only the caller's own shop is read or written.
  r.get('/api/seller/store-hours', async (ctx) => {
    const { shop } = await requireSeller(ctx)
    const storeHours = readStoreHours(shop.store_hours)
    return { ...storeHours, ...storeHoursStatus(storeHours) }
  })
  r.put('/api/seller/store-hours', async (ctx) => {
    const { shop, user } = await requireSeller(ctx, 'shop')
    const result = validateStoreHours(ctx.body, readStoreHours(shop.store_hours).closures)
    if ('details' in result) invalid(result.details)
    const storeHours = (result as { value: ReturnType<typeof readStoreHours> }).value
    await sql`update shops set store_hours = ${storeHours} where id = ${shop.id}`
    await audit(user.email, 'Store hours updated')
    return { ...storeHours, ...storeHoursStatus(storeHours) }
  })

  r.get('/api/seller/payouts', async (ctx) => {
    const { shop, user } = await requireSeller(ctx)
    const [p] = await sql`select * from payout_accounts where shop_id = ${shop.id}`
    // A seller back from Stripe onboarding sees the account's current status (read-only; failures keep the stored one).
    // refreshConnectStatus never throws: with payments or Connect switched off it returns null.
    if (p?.status === 'onboarding' && p.stripe_account_id) {
      const fresh = await refreshConnectStatus(shop.id, { id: user.id, email: user.email })
      if (fresh) p.status = fresh
    }
    const settings = await getSettings()
    const vos = await sql`select vo.* from vendor_orders vo join orders o on o.id = vo.order_id where vo.shop_id = ${shop.id} and o.payment->>'status' = 'paid' order by vo.created_at desc`
    // After shipping labels (migration 0022): the amount the seller transfer sends.
    const sum = (f: (v: any) => boolean) => vos.filter(f).reduce((a: number, v: any) => a + v.payout_cents - (v.label_cost_cents ?? 0), 0)
    // WP9 Money view: weekly earnings and payout states from the same orders plus their transfer operations.
    const transfers = await transfersFor(sql, vos.map((v: any) => v.id))
    const hold = await new SqlPaymentTransaction(sql).payoutHoldUntil(shop.id)
    const money = sellerMoney(vos as any, transfers, new Date(), undefined, hold)
    return { money, status: p?.status || 'not_connected', availableCents: sum((v) => ['delivered', 'picked_up'].includes(v.status)), pendingCents: sum((v) => ['awaiting_shipment', 'shipped', 'preparing_pickup', 'ready_for_pickup'].includes(v.status)),
      feeRate: settings.platformFeeRate, orders: vos.map((v: any) => ({ id: v.id, status: v.status, subtotalCents: v.subtotal_cents, shippingCents: v.shipping_cents, platformFeeCents: v.platform_fee_cents, payoutCents: v.payout_cents, labelCostCents: v.label_cost_cents ?? 0 })) }
  })

  r.post('/api/seller/payouts/onboarding', async (ctx) => {
    const { shop, user } = await requireSeller(ctx, 'payouts')
    // Same rule as checkout: a complete, activated Stripe setup, or the explicit local no-charge test mode.
    // Missing or partial configuration is a 503 and never marks a payout account active.
    if (checkoutPaymentMode() === 'none') {
      await sql`update payout_accounts set status = 'active' where shop_id = ${shop.id}`
      await audit(user.email, 'Payout account marked active (local test mode, no Stripe)')
      return { url: null }
    }
    return startConnectOnboarding(shop.id,{id:user.id,email:user.email})
  })

  r.get('/api/seller/verification', async (ctx) => {
    const { shop } = await requireSeller(ctx)
    const [v] = await sql`select * from verifications where shop_id = ${shop.id}`
    const d = v?.data || {}
    // Address is never echoed back in full; only city/state for confirmation.
    return { status: v?.status || 'not_started', submittedAt: v?.submitted_at, businessType: d.businessType, legalName: d.legalName, businessName: d.businessName, phone: d.phone, city: d.city, state: d.state, homeBased: d.homeBased }
  })
  r.put('/api/seller/verification', async (ctx) => {
    const { shop, user } = await requireSeller(ctx, 'shop')
    const b = ctx.body || {}, details: any[] = []
    if (!['individual', 'business'].includes(b.businessType)) details.push({ field: 'businessType', message: 'Choose a business type' })
    if (!String(b.legalName || '').trim()) details.push({ field: 'legalName', message: 'Enter your legal name' })
    if (!/^[\d\s()+-]{10,}$/.test(b.phone || '')) details.push({ field: 'phone', message: 'Enter a valid phone number' })
    if (!String(b.addressLine1 || '').trim() || !String(b.city || '').trim() || !US_STATES[b.state] || !isZip(b.zip)) details.push({ field: 'address', message: 'Enter your full US business address' })
    if (!b.agreement) details.push({ field: 'agreement', message: 'Accept the seller agreement' })
    if (details.length) invalid(details)
    const data = { businessType: b.businessType, legalName: String(b.legalName).trim(), businessName: String(b.businessName || '').trim(), phone: String(b.phone).trim(),
      addressLine1: String(b.addressLine1).trim(), city: String(b.city).trim(), state: b.state, zip: String(b.zip).trim(), homeBased: !!b.homeBased, agreementAcceptedAt: new Date().toISOString() }
    // submit_verification (0008) checks ownership again and refuses to replace verified data.
    const [v] = await callContract('submit_verification_error', SUBMIT_VERIFICATION_ERRORS,
      () => sql`select verification_status from submit_verification(${user.id}::text, ${shop.id}::text, ${JSON.stringify(data)}::jsonb)`)
    await audit(user.email, `Verification submitted: ${shop.name}`)
    return { status: v.verification_status, submittedAt: new Date().toISOString(), businessType: data.businessType, legalName: data.legalName, businessName: data.businessName, phone: data.phone, city: data.city, state: data.state, homeBased: data.homeBased }
  })

  r.get('/api/seller/reviews', async (ctx) => {
    const { shop } = await requireSeller(ctx)
    return (await sql`select r.*, p.title as product_title from reviews r join products p on p.id = r.product_id where r.shop_id = ${shop.id} order by r.created_at desc`).map(toReview)
  })
  r.post('/api/seller/reviews/:id/reply', async (ctx) => {
    const { shop } = await requireSeller(ctx, 'communication')
    const text = String(ctx.body?.body || '').trim()
    if (!text || text.length > 1000) invalid([{ field: 'body', message: 'Write a reply (max 1,000 characters)' }])
    const [row] = await sql`update reviews set reply = ${text} where id = ${ctx.params.id} and shop_id = ${shop.id} and reply is null returning *`
    if (!row) fail(409, 'ALREADY_REPLIED', 'You can reply to a review once.')
    return toReview(row)
  })
}

// ---------- Money movements shared with admin ----------
/** Admin refund of one shop order; see lib/refunds.ts for the reserve, send and record steps. */
export const refundVendorOrder = async (vo: any, amountCents: number, reason: string, actor: string) => {
  await refundVendorOrderService({ orderId: vo.order_id, vendorOrderId: vo.id, kind: 'admin', amountCents, reason, actor })
}
