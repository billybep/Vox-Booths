// Shipping with Shippo (migration 0022; docs/SHIPPO_INTEGRATION_PLAN.md; contract: docs/API_CONTRACT.md "Shipping with
// Shippo"). This file holds the seller's shipping setup: the private ship-from and return addresses, parcel presets and
// the live-rates switch. Later steps (live rates at checkout, labels, tracking) add their routes here.
//
// The shop is always the signed-in seller's own (rule 8). Addresses are private (rule 7): they are returned only to the
// owning seller, and sent only to Shippo. Until 0022 is applied the tables do not exist: the setup reads as
// unavailable and writes answer 503 FEATURE_UNAVAILABLE. Without SHIPPO_API_TOKEN live rates stay off.
import { Router, fail, invalid, notFound, type Ctx, type ErrorDetail } from '../lib/http'
import { MAX_PARCEL_PRESETS, type AddressInput, type AddressRow, type PresetInput, type PresetRow, type ShippingStore } from '../lib/shipping-store'
import { ShippoError, type ShippoAddress, type ShippoClient } from '../lib/shippo'

export interface ShippingDeps {
  store: ShippingStore
  /** The signed-in seller and their shop, checked for `access` (lib/shop-policy.ts). */
  requireSellerShop(ctx: Ctx, access: 'read' | 'shop'): Promise<{ shop: { id: string; shipping: Record<string, any> }; user: { id: string; email: string } }>
  shippo: ShippoClient | null
  audit(actor: string, action: string): Promise<void>
  log(entry: Record<string, unknown>): void
  newId(prefix: string): string
  now(): Date
}

let cached: Promise<ShippingDeps> | null = null
const realDeps = (): Promise<ShippingDeps> => (cached ??= (async () => {
  const [{ sql, uid, audit }, auth, { createShippingStore }, shippo] = await Promise.all([import('../lib/db'), import('../lib/auth'), import('../lib/shipping-store'), import('../lib/shippo')])
  const config = shippo.readShippo()
  return {
    store: createShippingStore(sql as any),
    async requireSellerShop(ctx, access) { const { shop, user } = await auth.requireSeller(ctx, access as any); return { shop: shop as any, user: user as any } },
    shippo: config ? shippo.createShippoClient(config) : null,
    audit: async (actor, action) => { await audit(actor, action) },
    log: (entry) => console.error(JSON.stringify(entry)),
    newId: uid, now: () => new Date(),
  }
})())

/** SQLSTATE 42P01 (undefined_table): migration 0022 is not applied yet. */
const missingTable = (e: unknown) => !!e && typeof e === 'object' && ['errno', 'code'].some((k) => (e as any)[k] === '42P01')
async function read<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try { return await fn() } catch (e) { if (missingTable(e)) return fallback; throw e }
}
async function write<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch (e) {
    if (missingTable(e)) fail(503, 'FEATURE_UNAVAILABLE', 'Shipping labels and live rates are not available yet. Please try again later.')
    throw e
  }
}

const KIND: Record<string, AddressRow['kind']> = { 'ship-from': 'ship_from', return: 'return' }
const addressDto = (a: AddressRow | undefined) => a ? {
  name: a.name, line1: a.line1, line2: a.line2, city: a.city, state: a.state, zip: a.zip, phone: a.phone,
  isHomeAddress: a.is_home_address, homeAddressAcknowledged: !!a.home_ack_at, validated: !!a.validated_at,
} : null
const presetDto = (p: PresetRow) => ({ id: p.id, name: p.name, lengthTenthsIn: p.length_tenths_in, widthTenthsIn: p.width_tenths_in, heightTenthsIn: p.height_tenths_in, weightOz: p.weight_oz })

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
export function addressErrors(b: any): { details: ErrorDetail[]; value: Omit<AddressInput, 'home_ack_at' | 'shippo_address_id' | 'validated_at'> } {
  const details: ErrorDetail[] = []
  const name = str(b?.name), line1 = str(b?.line1), line2 = str(b?.line2), city = str(b?.city), state = str(b?.state).toUpperCase(), zip = str(b?.zip), phone = str(b?.phone)
  if (!name || name.length > 100) details.push({ field: 'name', message: 'Enter the name to print on labels' })
  if (!line1 || line1.length > 120) details.push({ field: 'line1', message: 'Enter the street address' })
  if (line2.length > 120) details.push({ field: 'line2', message: 'Keep this line to 120 characters' })
  if (!city || city.length > 80) details.push({ field: 'city', message: 'Enter the city' })
  if (!/^[A-Z]{2}$/.test(state)) details.push({ field: 'state', message: 'Enter the 2-letter state code' })
  if (!/^[0-9]{5}(-[0-9]{4})?$/.test(zip)) details.push({ field: 'zip', message: 'Enter a 5-digit ZIP code' })
  if (phone && !/^[0-9+() .-]{7,25}$/.test(phone)) details.push({ field: 'phone', message: 'Enter a valid phone number' })
  if (b?.isHomeAddress != null && typeof b.isHomeAddress !== 'boolean') details.push({ field: 'isHomeAddress', message: 'Choose yes or no' })
  return { details, value: { name, line1, line2, city, state, zip, phone, is_home_address: b?.isHomeAddress === true } }
}

export function presetErrors(b: any): { details: ErrorDetail[]; value: PresetInput } {
  const details: ErrorDetail[] = []
  const name = str(b?.name)
  if (!name || name.length > 60) details.push({ field: 'name', message: 'Name this package size' })
  const dim = (k: string) => { const v = b?.[k]; if (!Number.isInteger(v) || v < 1 || v > 1200) details.push({ field: k, message: 'Enter a size between 0.1 and 120 inches' }); return v }
  const value = { name, length_tenths_in: dim('lengthTenthsIn'), width_tenths_in: dim('widthTenthsIn'), height_tenths_in: dim('heightTenthsIn'), weight_oz: b?.weightOz }
  if (!Number.isInteger(b?.weightOz) || b.weightOz < 1 || b.weightOz > 2400) details.push({ field: 'weightOz', message: 'Enter a weight between 1 oz and 150 lb' })
  return { details, value }
}

export const toShippoAddress = (a: Pick<AddressRow, 'name' | 'line1' | 'line2' | 'city' | 'state' | 'zip' | 'phone'>): ShippoAddress =>
  ({ name: a.name, street1: a.line1, street2: a.line2 || undefined, city: a.city, state: a.state, zip: a.zip, country: 'US', phone: a.phone || undefined })

export function shippingRoutes(r: Router, injected?: ShippingDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())
  async function setup(d: ShippingDeps, shop: { id: string; shipping: Record<string, any> }) {
    const [addresses, presets] = await Promise.all([read(() => d.store.addresses(shop.id), null), read(() => d.store.presets(shop.id), null)])
    const tables = addresses !== null && presets !== null
    const shipFrom = addresses?.find((a) => a.kind === 'ship_from'), ret = addresses?.find((a) => a.kind === 'return')
    const defaultId = typeof shop.shipping?.defaultParcelPresetId === 'string' ? shop.shipping.defaultParcelPresetId : null
    const missing: string[] = []
    if (!shipFrom) missing.push('shipFrom')
    if (!presets?.length) missing.push('parcelPreset')
    if (!defaultId || !presets?.some((p) => p.id === defaultId)) missing.push('defaultParcelPreset')
    return {
      available: tables && !!d.shippo,
      liveRates: tables && !!d.shippo && shop.shipping?.liveRates === true && missing.length === 0,
      defaultParcelPresetId: presets?.some((p) => p.id === defaultId) ? defaultId : null,
      shipFrom: addressDto(shipFrom), returnAddress: addressDto(ret),
      parcelPresets: (presets ?? []).map(presetDto), maxParcelPresets: MAX_PARCEL_PRESETS, missing,
    }
  }

  r.get('/api/seller/shipping/setup', async (ctx) => {
    const d = await deps(), { shop } = await d.requireSellerShop(ctx, 'read')
    return setup(d, shop)
  })

  r.put('/api/seller/shipping/addresses/:kind', async (ctx) => {
    const d = await deps(), { shop, user } = await d.requireSellerShop(ctx, 'shop')
    const kind = KIND[ctx.params.kind!]
    if (!kind) notFound('Address')
    const { details, value } = addressErrors(ctx.body)
    const ack = ctx.body?.homeAddressAcknowledged === true
    // The return address is printed on the buyer's parcel; a home address there needs the seller's acknowledgement.
    if (kind === 'return' && value.is_home_address && !ack) details.push({ field: 'homeAddressAcknowledged', message: 'Confirm that buyers will see this address on the parcel' })
    if (details.length) invalid(details)
    let validated: { addressId: string | null; at: Date | null } = { addressId: null, at: null }
    if (d.shippo) {
      try {
        const v = await d.shippo.validateAddress(toShippoAddress(value))
        if (!v.valid) invalid([{ field: 'line1', message: 'This address could not be verified. Please check the street, city and ZIP code.' }])
        validated = { addressId: v.addressId, at: d.now() }
      } catch (e) {
        if (!(e instanceof ShippoError)) throw e
        d.log(e.toLog()) // stored unverified; labels verify again before buying
      }
    }
    const row = await write(() => d.store.saveAddress(shop.id, kind, d.newId('adr'), {
      ...value, home_ack_at: kind === 'return' && value.is_home_address ? d.now() : null, shippo_address_id: validated.addressId, validated_at: validated.at,
    }))
    await d.audit(user.email, kind === 'ship_from' ? 'Ship-from address updated' : 'Return address updated')
    return addressDto(row)
  })

  r.delete('/api/seller/shipping/addresses/:kind', async (ctx) => {
    const d = await deps(), { shop, user } = await d.requireSellerShop(ctx, 'shop')
    const kind = KIND[ctx.params.kind!]
    if (!kind) notFound('Address')
    if (kind === 'ship_from' && shop.shipping?.liveRates === true) fail(409, 'LIVE_RATES_ON', 'Turn live rates off before removing the ship-from address.')
    const removed = await write(() => d.store.deleteAddress(shop.id, kind))
    if (removed) await d.audit(user.email, kind === 'ship_from' ? 'Ship-from address removed' : 'Return address removed')
    return { removed }
  })

  r.post('/api/seller/shipping/presets', async (ctx) => {
    const d = await deps(), { shop } = await d.requireSellerShop(ctx, 'shop')
    const { details, value } = presetErrors(ctx.body)
    if (details.length) invalid(details)
    const existing = await write(() => d.store.presets(shop.id))
    if (existing.length >= MAX_PARCEL_PRESETS) fail(409, 'TOO_MANY_PRESETS', `You can save up to ${MAX_PARCEL_PRESETS} package sizes.`)
    const row = await write(() => d.store.createPreset(shop.id, d.newId('pkg'), value))
    // The first package size becomes the default, so live rates need one step less.
    if (!existing.length && !shop.shipping?.defaultParcelPresetId) await write(() => d.store.mergeShopShipping(shop.id, { defaultParcelPresetId: row.id }))
    return presetDto(row)
  })

  r.put('/api/seller/shipping/presets/:id', async (ctx) => {
    const d = await deps(), { shop } = await d.requireSellerShop(ctx, 'shop')
    const { details, value } = presetErrors(ctx.body)
    if (details.length) invalid(details)
    const row = await write(() => d.store.updatePreset(shop.id, ctx.params.id!, value))
    if (!row) notFound('Package size')
    return presetDto(row!)
  })

  r.delete('/api/seller/shipping/presets/:id', async (ctx) => {
    const d = await deps(), { shop } = await d.requireSellerShop(ctx, 'shop')
    if (shop.shipping?.defaultParcelPresetId === ctx.params.id && shop.shipping?.liveRates === true) fail(409, 'PRESET_IN_USE', 'This is the package size live rates use. Choose another default first.')
    const removed = await write(() => d.store.deletePreset(shop.id, ctx.params.id!))
    if (!removed) notFound('Package size')
    if (shop.shipping?.defaultParcelPresetId === ctx.params.id) await write(() => d.store.mergeShopShipping(shop.id, { defaultParcelPresetId: null }))
    return { removed }
  })

  // The live-rates switch and the default package size. Stored in shops.shipping beside the flat-rate settings.
  r.put('/api/seller/shipping/live-rates', async (ctx) => {
    const d = await deps(), { shop, user } = await d.requireSellerShop(ctx, 'shop')
    const b = ctx.body || {}
    if (typeof b.liveRates !== 'boolean') invalid([{ field: 'liveRates', message: 'Choose on or off' }])
    if (b.defaultParcelPresetId != null && typeof b.defaultParcelPresetId !== 'string') invalid([{ field: 'defaultParcelPresetId', message: 'Choose a package size' }])
    const presets = await write(() => d.store.presets(shop.id))
    const defaultId = b.defaultParcelPresetId === undefined ? (shop.shipping?.defaultParcelPresetId ?? null) : b.defaultParcelPresetId
    if (defaultId && !presets.some((p) => p.id === defaultId)) invalid([{ field: 'defaultParcelPresetId', message: 'Choose one of your package sizes' }])
    if (b.liveRates) {
      if (!d.shippo) fail(503, 'SHIPPING_UNAVAILABLE', 'Live rates are not available yet.')
      const addresses = await write(() => d.store.addresses(shop.id))
      const missing: ErrorDetail[] = []
      if (!addresses.some((a) => a.kind === 'ship_from')) missing.push({ field: 'shipFrom', message: 'Add the address you ship from' })
      if (!defaultId) missing.push({ field: 'defaultParcelPresetId', message: 'Choose a default package size' })
      if (missing.length) fail(409, 'LIVE_RATES_INCOMPLETE', 'Finish your shipping setup first.', missing)
    }
    const shipping = await write(() => d.store.mergeShopShipping(shop.id, { liveRates: b.liveRates, defaultParcelPresetId: defaultId }))
    await d.audit(user.email, b.liveRates ? 'Live shipping rates turned on' : 'Live shipping rates turned off')
    return setup(d, { id: shop.id, shipping })
  })
}
