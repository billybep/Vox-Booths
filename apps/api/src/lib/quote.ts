// The authoritative money calculation: per-shop shipping, tax, totals.
// Used by POST /api/checkout/quote and POST /api/orders. Never computed in apps.
import { sql, getSettings, type Tx } from './db'
import { shopSummary } from './catalog'

export interface QuoteLine { productId: string; variant?: string | null; personalization?: string | null; quantity: number }
export interface QuoteInput { items?: QuoteLine[]; destination?: { state?: string; zip?: string }; delivery?: Record<string, 'ship' | 'pickup'> }

/** shippingOverrides: per-shop shipping from live rates (lib/live-rates.ts), never from the client body.
 *  taxOverrides: per-shop tax from Stripe Tax (lib/stripe-tax.ts); used only when every shop has one, else the state rates. */
export async function buildQuote({ items = [], destination = {}, delivery = {} }: QuoteInput, tx: Tx = sql, shippingOverrides: Record<string, number> = {}, taxOverrides: Record<string, number> | null = null) {
  const settings = await getSettings(tx)
  const ids = [...new Set(items.map((i) => String(i.productId)))]
  const rows = ids.length ? await tx`
    select p.*, s.status as shop_status, s.shipping as shop_shipping, s.slug as s_slug, s.name as s_name, s.city as s_city, s.state as s_state,
      s.logo as s_logo, s.brand_color as s_brand_color, s.founding as s_founding, v.status as s_verification_status
    from products p join shops s on s.id = p.shop_id left join verifications v on v.shop_id = s.id
    where p.id in ${tx(ids)}` : []
  const byId = new Map(rows.map((r: any) => [r.id, r]))
  const errors: { productId: string; message: string }[] = []
  const groups = new Map<string, any[]>()
  const shopsMeta = new Map<string, any>()

  for (const line of items) {
    const p: any = byId.get(String(line.productId))
    if (!p || p.status !== 'published' || p.shop_status !== 'approved') { errors.push({ productId: String(line.productId), message: 'This item is no longer available.' }); continue }
    const qty = Math.max(1, Math.min(99, Math.floor(Number(line.quantity) || 1)))
    const opt = p.variants?.options?.find((o: any) => o.label === line.variant)
    if (p.variants && !opt) { errors.push({ productId: p.id, message: `Choose a ${String(p.variants.name).toLowerCase()}.` }); continue }
    const pers = String(line.personalization || '').trim()
    if (p.personalization?.required && !pers) { errors.push({ productId: p.id, message: 'Personalization is required for this item.' }); continue }
    if (p.personalization && pers.length > p.personalization.maxLength) { errors.push({ productId: p.id, message: 'Personalization is too long.' }); continue }
    if (!p.personalization && pers) { errors.push({ productId: p.id, message: 'This item cannot be personalized.' }); continue }
    const available = opt && opt.stock != null ? opt.stock : p.stock
    if (available != null && qty > available) { errors.push({ productId: p.id, message: available === 0 ? 'Sold out.' : `Only ${available} left.` }); continue }
    const unit = opt?.priceCents ?? p.sale_price_cents ?? p.price_cents
    if (!groups.has(p.shop_id)) groups.set(p.shop_id, [])
    shopsMeta.set(p.shop_id, p)
    groups.get(p.shop_id)!.push({
      productId: p.id, slug: p.slug, title: p.title, image: p.images?.[0] || '', variant: opt ? opt.label : null, variantName: p.variants?.name || null,
      personalization: pers || null, quantity: qty, unitCents: unit, lineCents: unit * qty, processingDays: p.processing_days || p.shop_shipping.processingDays,
    })
  }

  const rate = destination.state ? settings.fallbackTaxRates[destination.state] ?? 0.06 : null
  const stripeTax = !!taxOverrides && [...groups.keys()].length > 0 && [...groups.keys()].every((k) => Number.isSafeInteger(taxOverrides[k]) && taxOverrides[k]! >= 0)
  const shops = [...groups.entries()].map(([shopId, lines]) => {
    const meta = shopsMeta.get(shopId), cfg = meta.shop_shipping
    const subtotalCents = lines.reduce((a, l) => a + l.lineCents, 0)
    const method = delivery[shopId] === 'pickup' && cfg.pickup ? 'pickup' : 'ship'
    const free = cfg.flatRateCents === 0 || (cfg.freeOverCents != null && subtotalCents >= cfg.freeOverCents)
    const live = method === 'ship' && !free && Number.isInteger(shippingOverrides[shopId])
    const shippingCents = method === 'pickup' || free ? 0 : live ? shippingOverrides[shopId]! : cfg.flatRateCents
    const taxCents = stripeTax ? taxOverrides![shopId]! : rate == null ? 0 : Math.round((subtotalCents + shippingCents) * rate)
    const processingDays = lines.reduce((m, l) => [Math.max(m[0], l.processingDays[0]), Math.max(m[1], l.processingDays[1])], [0, 0])
    const shop = shopSummary({ id: shopId, slug: meta.s_slug, name: meta.s_name, city: meta.s_city, state: meta.s_state, logo: meta.s_logo, brand_color: meta.s_brand_color, founding: meta.s_founding, shipping: cfg, verification_status: meta.s_verification_status })
    return { shopId, shop, items: lines, delivery: method, pickupAvailable: !!cfg.pickup, freeOverCents: cfg.freeOverCents, flatRateCents: cfg.flatRateCents,
      liveRates: cfg.liveRates === true, shippingMethod: (method === 'pickup' ? 'pickup' : live ? 'live' : 'flat') as 'pickup' | 'live' | 'flat',
      processingDays, subtotalCents, shippingCents, taxCents, totalCents: subtotalCents + shippingCents + taxCents }
  })
  const sum = (k: 'subtotalCents' | 'shippingCents' | 'taxCents' | 'totalCents') => shops.reduce((a, s) => a + s[k], 0)
  return { currency: 'USD', shops, errors, itemsCents: sum('subtotalCents'), shippingCents: sum('shippingCents'), taxCents: sum('taxCents'), totalCents: sum('totalCents'),
    taxEstimated: !stripeTax && rate == null, taxSource: (stripeTax ? 'stripe' : 'rates') as 'stripe' | 'rates', taxRegion: destination.state || null, platformFeeRate: settings.platformFeeRate }
}
