import type { ShippoAddress } from './shippo'
// SQL for shipping with Shippo (migration 0022). Every query is filtered by the caller's shop id, which the routes take
// from the session, never from the request (rule 8). Addresses are private (rule 7): they leave this module only to
// the owning seller and to Shippo.

export interface AddressRow {
  id: string; shop_id: string; kind: 'ship_from' | 'return'; name: string; line1: string; line2: string; city: string; state: string; zip: string
  phone: string; is_home_address: boolean; home_ack_at: Date | null; shippo_address_id: string | null; validated_at: Date | null
}
export interface PresetRow { id: string; shop_id: string; name: string; length_tenths_in: number; width_tenths_in: number; height_tenths_in: number; weight_oz: number }
export type AddressInput = Pick<AddressRow, 'name' | 'line1' | 'line2' | 'city' | 'state' | 'zip' | 'phone' | 'is_home_address' | 'home_ack_at' | 'shippo_address_id' | 'validated_at'>
export type PresetInput = Pick<PresetRow, 'name' | 'length_tenths_in' | 'width_tenths_in' | 'height_tenths_in' | 'weight_oz'>

export interface RateQuoteRow {
  id: string; shop_id: string; context_hash: string; shippo_shipment_id: string; shippo_rate_id: string; carrier: string; service_token: string
  service_name: string; amount_cents: number; estimated_days: number | null; expires_at: Date; consumed_by_vendor_order_id: string | null
}
export type RateQuoteInput = Omit<RateQuoteRow, 'consumed_by_vendor_order_id'>

export const MAX_PARCEL_PRESETS = 10

export const toShippoAddress = (a: Pick<AddressRow, 'name' | 'line1' | 'line2' | 'city' | 'state' | 'zip' | 'phone'>): ShippoAddress =>
  ({ name: a.name, street1: a.line1, street2: a.line2 || undefined, city: a.city, state: a.state, zip: a.zip, country: 'US', phone: a.phone || undefined })

export interface ShippingStore {
  addresses(shopId: string): Promise<AddressRow[]>
  saveAddress(shopId: string, kind: AddressRow['kind'], id: string, a: AddressInput): Promise<AddressRow>
  deleteAddress(shopId: string, kind: AddressRow['kind']): Promise<boolean>
  presets(shopId: string): Promise<PresetRow[]>
  createPreset(shopId: string, id: string, p: PresetInput): Promise<PresetRow>
  updatePreset(shopId: string, id: string, p: PresetInput): Promise<PresetRow | null>
  deletePreset(shopId: string, id: string): Promise<boolean>
  /** Merges keys into shops.shipping (the JSON the flat-rate settings live in). */
  mergeShopShipping(shopId: string, patch: Record<string, unknown>): Promise<Record<string, any>>
  /** Unexpired, unused quotes for this shop and context (reused instead of asking Shippo again). */
  freshQuotes(shopId: string, contextHash: string, now: Date): Promise<RateQuoteRow[]>
  saveQuotes(rows: RateQuoteInput[]): Promise<void>
  quotesByIds(ids: string[]): Promise<RateQuoteRow[]>
  /** What live rates need for one shop: ship-from address, default parcel preset, product weights (ounces). */
  rateContext(shopId: string, productIds: string[]): Promise<{ shipFrom: AddressRow | null; preset: PresetRow | null; weights: Record<string, number | null> }>
}

export function createShippingStore(sql: any): ShippingStore {
  return {
    async addresses(shopId) { return await sql`select * from shop_addresses where shop_id = ${shopId} order by kind` },
    async saveAddress(shopId, kind, id, a) {
      const [row] = await sql`
        insert into shop_addresses (id, shop_id, kind, name, line1, line2, city, state, zip, phone, is_home_address, home_ack_at, shippo_address_id, validated_at)
        values (${id}, ${shopId}, ${kind}, ${a.name}, ${a.line1}, ${a.line2}, ${a.city}, ${a.state}, ${a.zip}, ${a.phone}, ${a.is_home_address}, ${a.home_ack_at}, ${a.shippo_address_id}, ${a.validated_at})
        on conflict (shop_id, kind) do update set name = excluded.name, line1 = excluded.line1, line2 = excluded.line2, city = excluded.city,
          state = excluded.state, zip = excluded.zip, phone = excluded.phone, is_home_address = excluded.is_home_address, home_ack_at = excluded.home_ack_at,
          shippo_address_id = excluded.shippo_address_id, validated_at = excluded.validated_at, updated_at = now()
        returning *`
      return row
    },
    async deleteAddress(shopId, kind) { return (await sql`delete from shop_addresses where shop_id = ${shopId} and kind = ${kind} returning id`).length > 0 },
    async presets(shopId) { return await sql`select * from shop_parcel_presets where shop_id = ${shopId} order by created_at, id` },
    async createPreset(shopId, id, p) {
      const [row] = await sql`insert into shop_parcel_presets (id, shop_id, name, length_tenths_in, width_tenths_in, height_tenths_in, weight_oz)
        values (${id}, ${shopId}, ${p.name}, ${p.length_tenths_in}, ${p.width_tenths_in}, ${p.height_tenths_in}, ${p.weight_oz}) returning *`
      return row
    },
    async updatePreset(shopId, id, p) {
      const [row] = await sql`update shop_parcel_presets set name = ${p.name}, length_tenths_in = ${p.length_tenths_in}, width_tenths_in = ${p.width_tenths_in},
        height_tenths_in = ${p.height_tenths_in}, weight_oz = ${p.weight_oz} where shop_id = ${shopId} and id = ${id} returning *`
      return row ?? null
    },
    async deletePreset(shopId, id) { return (await sql`delete from shop_parcel_presets where shop_id = ${shopId} and id = ${id} returning id`).length > 0 },
    async mergeShopShipping(shopId, patch) {
      const [row] = await sql`update shops set shipping = shipping || ${JSON.stringify(patch)}::text::jsonb where id = ${shopId} returning shipping`
      return row.shipping
    },
    async freshQuotes(shopId, contextHash, now) {
      return await sql`select * from shipping_rate_quotes where shop_id = ${shopId} and context_hash = ${contextHash}
        and consumed_by_vendor_order_id is null and expires_at > ${now} order by amount_cents, id`
    },
    async saveQuotes(rows) {
      for (const q of rows) {
        await sql`insert into shipping_rate_quotes (id, shop_id, context_hash, shippo_shipment_id, shippo_rate_id, carrier, service_token, service_name, amount_cents, estimated_days, expires_at)
          values (${q.id}, ${q.shop_id}, ${q.context_hash}, ${q.shippo_shipment_id}, ${q.shippo_rate_id}, ${q.carrier}, ${q.service_token}, ${q.service_name}, ${q.amount_cents}, ${q.estimated_days}, ${q.expires_at})`
      }
    },
    async quotesByIds(ids) { return ids.length ? await sql`select * from shipping_rate_quotes where id in ${sql(ids)}` : [] },
    async rateContext(shopId, productIds) {
      const [[shipFrom], [preset], products] = await Promise.all([
        sql`select * from shop_addresses where shop_id = ${shopId} and kind = 'ship_from'`,
        sql`select p.* from shop_parcel_presets p join shops s on s.id = p.shop_id where p.shop_id = ${shopId} and p.id = s.shipping->>'defaultParcelPresetId'`,
        productIds.length ? sql`select id, weight_oz from products where shop_id = ${shopId} and id in ${sql(productIds)}` : Promise.resolve([]),
      ])
      return { shipFrom: shipFrom ?? null, preset: preset ?? null, weights: Object.fromEntries(products.map((p: any) => [p.id, p.weight_oz == null ? null : Number(p.weight_oz)])) }
    },
  }
}
