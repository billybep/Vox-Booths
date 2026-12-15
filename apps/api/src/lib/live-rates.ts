// Live carrier rates at checkout (docs/SHIPPO_INTEGRATION_PLAN.md §1 item 1, §3). Backend only (rule 2): the API asks
// Shippo, stores each offered rate in shipping_rate_quotes and sends the client only our quote id and the amount. At
// order time the amount is read back from the stored quote, never from the client.
//
// A shop gets live rates only when every condition holds: the shop switched them on, the vendor order ships (not
// pickup), its flat-rate rules would charge shipping (a free-shipping promise always wins), Shippo is configured, the
// destination is a full US street address, and the shop has a ship-from address and a default package size. Anything
// else, including a Shippo error, a timeout or no rates, falls back to the flat rate without failing checkout.
import { createHash } from 'node:crypto'
import { toShippoAddress, type RateQuoteRow, type ShippingStore } from './shipping-store'
import { ShippoError, type ShippoClient } from './shippo'

export const RATE_QUOTE_TTL_MS = 20 * 60_000
export const MAX_OPTIONS_PER_SHOP = 6

export interface LiveRateDeps { store: ShippingStore; shippo: ShippoClient | null; newId(prefix: string): string; now(): Date; log(entry: Record<string, unknown>): void }
export interface Destination { line1?: string; line2?: string; city?: string; state?: string; zip?: string }
export interface QuoteShop { shopId: string; delivery: string; liveRates?: boolean; flatRateCents: number; freeOverCents: number | null; subtotalCents: number; items: { productId: string; variant: string | null; quantity: number }[] }
export interface ShippingOption { quoteId: string; carrier: string; service: string; amountCents: number; estimatedDays: number | null; expiresAt: string }

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
export const fullDestination = (d: Destination) => !!(norm(d.line1) && norm(d.city) && /^[A-Z]{2}$/.test(String(d.state ?? '')) && /^\d{5}(-\d{4})?$/.test(String(d.zip ?? '').trim()))

/** Ties a quote to the shop, the destination and the exact lines; a changed bag or address needs new rates. */
export function rateContextHash(shopId: string, d: Destination, items: QuoteShop['items']) {
  const lines = items.map((i) => `${i.productId}|${i.variant ?? ''}|${i.quantity}`).sort().join(';')
  return createHash('sha256').update(JSON.stringify([shopId, norm(d.line1), norm(d.line2), norm(d.city), String(d.state ?? ''), String(d.zip ?? '').trim().slice(0, 5), lines])).digest('hex')
}

const wouldCharge = (s: QuoteShop) => s.delivery === 'ship' && s.flatRateCents > 0 && !(s.freeOverCents != null && s.subtotalCents >= s.freeOverCents)
export const liveCandidate = (s: QuoteShop) => s.liveRates === true && wouldCharge(s)

const toOption = (q: RateQuoteRow): ShippingOption => ({ quoteId: q.id, carrier: q.carrier, service: q.service_name, amountCents: q.amount_cents, estimatedDays: q.estimated_days, expiresAt: new Date(q.expires_at).toISOString() })
const missingTable = (e: unknown) => !!e && typeof e === 'object' && ['errno', 'code'].some((k) => (e as any)[k] === '42P01')

/** Rate options for one shop, reusing fresh stored quotes; [] means "use the flat rate". Never throws for Shippo or a missing 0022. */
export async function shopRateOptions(shop: QuoteShop, dest: Destination, deps: LiveRateDeps): Promise<ShippingOption[]> {
  if (!deps.shippo || !liveCandidate(shop) || !fullDestination(dest)) return []
  try {
    const hash = rateContextHash(shop.shopId, dest, shop.items)
    const fresh = await deps.store.freshQuotes(shop.shopId, hash, deps.now())
    if (fresh.length) return fresh.map(toOption)
    const ctx = await deps.store.rateContext(shop.shopId, shop.items.map((i) => i.productId))
    if (!ctx.shipFrom || !ctx.preset) return []
    // The package: the default preset's size; its weight, or the items' listed weights when they are heavier.
    const itemsOz = shop.items.reduce((sum, i) => sum + Math.ceil(ctx.weights[i.productId] ?? 0) * i.quantity, 0)
    const parcel = { lengthTenthsIn: ctx.preset.length_tenths_in, widthTenthsIn: ctx.preset.width_tenths_in, heightTenthsIn: ctx.preset.height_tenths_in, weightOz: Math.min(2400, Math.max(ctx.preset.weight_oz, itemsOz)) }
    const to = { name: 'Buyer', street1: String(dest.line1).trim(), street2: String(dest.line2 ?? '').trim() || undefined, city: String(dest.city).trim(), state: String(dest.state), zip: String(dest.zip).trim(), country: 'US' as const }
    const rates = (await deps.shippo.rates({ from: toShippoAddress(ctx.shipFrom), to, parcel, metadata: `shop:${shop.shopId}` })).slice(0, MAX_OPTIONS_PER_SHOP)
    if (!rates.length) return []
    const expires = new Date(deps.now().getTime() + RATE_QUOTE_TTL_MS)
    const rows = rates.map((r) => ({
      id: deps.newId('rq'), shop_id: shop.shopId, context_hash: hash, shippo_shipment_id: r.shipmentId, shippo_rate_id: r.rateId,
      carrier: r.carrier.slice(0, 40) || 'Carrier', service_token: r.serviceToken.slice(0, 80) || 'service', service_name: r.serviceName.slice(0, 120) || r.serviceToken.slice(0, 120) || 'Shipping',
      amount_cents: r.amountCents, estimated_days: r.estimatedDays != null && r.estimatedDays >= 0 && r.estimatedDays <= 60 ? r.estimatedDays : null, expires_at: expires,
    }))
    await deps.store.saveQuotes(rows)
    return rows.map((q) => toOption({ ...q, consumed_by_vendor_order_id: null }))
  } catch (e) {
    if (e instanceof ShippoError) { deps.log({ ...e.toLog(), shopId: shop.shopId }); return [] }
    if (missingTable(e)) return []
    throw e
  }
}

/**
 * Options for every live-rate shop, and the selected amount per shop: the buyer's choice when it is one of the
 * offered quotes, otherwise the cheapest. The selected amount becomes that shop's shipping in the quote.
 */
export async function liveRatesFor(shops: QuoteShop[], dest: Destination, selection: Record<string, { quoteId?: string } | undefined>, deps: LiveRateDeps) {
  const options: Record<string, ShippingOption[]> = {}, selected: Record<string, ShippingOption> = {}
  await Promise.all(shops.map(async (s) => {
    const opts = await shopRateOptions(s, dest, deps)
    if (!opts.length) return
    options[s.shopId] = opts
    selected[s.shopId] = opts.find((o) => o.quoteId === selection?.[s.shopId]?.quoteId) ?? opts.reduce((a, b) => (b.amountCents < a.amountCents ? b : a))
  }))
  return { options, selected }
}

export type ChosenRate = { quoteId: string; amountCents: number }
/**
 * Order time: checks each chosen quote against the stored row (same shop, unexpired, unused, same bag and address).
 * Returns the stored amounts; throws a 409-shaped error the route turns into SHIPPING_RATE_EXPIRED or _CHANGED.
 */
export async function checkChosenRates(shops: QuoteShop[], dest: Destination, chosen: Record<string, { quoteId?: unknown } | undefined>, deps: Pick<LiveRateDeps, 'store' | 'now'>) {
  const wanted = shops.filter((s) => typeof chosen?.[s.shopId]?.quoteId === 'string' && liveCandidate(s))
  const out: Record<string, ChosenRate> = {}
  if (!wanted.length) return out
  let rows: RateQuoteRow[]
  try { rows = await deps.store.quotesByIds(wanted.map((s) => String(chosen[s.shopId]!.quoteId))) } catch (e) { if (missingTable(e)) return out; throw e }
  const now = deps.now().getTime()
  const expired: string[] = [], changed: string[] = []
  for (const s of wanted) {
    const q = rows.find((r) => r.id === chosen[s.shopId]!.quoteId)
    if (!q || q.shop_id !== s.shopId || q.context_hash !== rateContextHash(s.shopId, dest, s.items)) changed.push(s.shopId)
    else if (q.consumed_by_vendor_order_id || new Date(q.expires_at).getTime() <= now) expired.push(s.shopId)
    else out[s.shopId] = { quoteId: q.id, amountCents: q.amount_cents }
  }
  if (expired.length) throw Object.assign(new Error('SHIPPING_RATE_EXPIRED'), { rateCode: 'SHIPPING_RATE_EXPIRED', shops: expired })
  if (changed.length) throw Object.assign(new Error('SHIPPING_RATE_CHANGED'), { rateCode: 'SHIPPING_RATE_CHANGED', shops: changed })
  return out
}
