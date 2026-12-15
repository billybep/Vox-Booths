// Stripe Tax behind a flag (STRIPE_TAX_ENABLED=1), with the existing per-state rates (settings.fallbackTaxRates) as the
// fallback. One Tax Calculation per shop (each shop is its own vendor order), amounts in integer cents, tax exclusive.
// Any Stripe problem (flag off, Stripe not configured, timeout, odd answer) falls back for the whole quote, so a buyer
// is never blocked by the tax provider and the whole order uses one tax source.

export interface TaxShop { shopId: string; subtotalCents: number; shippingCents: number }
export interface TaxDestination { line1?: string; city?: string; state?: string; zip?: string }
export type StripeCall = (path: string, params: Record<string, any>, method?: string, options?: { idempotencyKey?: string; timeoutMs?: number }) => Promise<any>
export interface StripeTaxDeps { enabled: boolean; stripe: StripeCall | null; log?: (e: Record<string, unknown>) => void }
export interface StripeTaxResult { source: 'stripe' | 'fallback'; taxCents: Record<string, number>; calculationIds: Record<string, string> }

export const readStripeTaxFlag = (e: Record<string, string | undefined> = process.env) => e.STRIPE_TAX_ENABLED === '1' || e.STRIPE_TAX_ENABLED === 'true'

const ZIP = /^\d{5}(-\d{4})?$/
const cents = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0

/** Asks Stripe Tax for each shop's tax. Returns source 'fallback' (and no amounts) whenever it cannot be trusted. */
export async function stripeTaxFor(shops: TaxShop[], to: TaxDestination, deps: StripeTaxDeps): Promise<StripeTaxResult> {
  const fallback: StripeTaxResult = { source: 'fallback', taxCents: {}, calculationIds: {} }
  if (!deps.enabled || !deps.stripe || !shops.length || !to.state || !ZIP.test(String(to.zip || ''))) return fallback
  try {
    const results = await Promise.all(shops.map(async (s) => {
      if (!cents(s.subtotalCents) || !cents(s.shippingCents)) throw new Error('bad amounts')
      const params: Record<string, any> = {
        currency: 'usd',
        'customer_details[address_source]': 'shipping',
        'customer_details[address][country]': 'US',
        'customer_details[address][state]': to.state,
        'customer_details[address][postal_code]': String(to.zip).slice(0, 5),
        'line_items[0][amount]': s.subtotalCents,
        'line_items[0][reference]': `shop:${s.shopId}`,
        'line_items[0][tax_behavior]': 'exclusive',
        'shipping_cost[amount]': s.shippingCents,
        'shipping_cost[tax_behavior]': 'exclusive',
      }
      if (to.line1) params['customer_details[address][line1]'] = String(to.line1).slice(0, 200)
      if (to.city) params['customer_details[address][city]'] = String(to.city).slice(0, 100)
      const calc = await deps.stripe!('/tax/calculations', params, 'POST', { timeoutMs: 4000 })
      const tax = calc?.tax_amount_exclusive
      if (calc?.object !== 'tax.calculation' || typeof calc.id !== 'string' || !cents(tax) || calc.currency !== 'usd') throw new Error('unexpected answer')
      if (calc.amount_total !== s.subtotalCents + s.shippingCents + tax) throw new Error('total mismatch')
      return [s.shopId, tax as number, calc.id as string] as const
    }))
    return { source: 'stripe', taxCents: Object.fromEntries(results.map(([k, t]) => [k, t])), calculationIds: Object.fromEntries(results.map(([k, , id]) => [k, id])) }
  } catch (e) {
    deps.log?.({ event: 'stripe_tax_fallback', reason: e instanceof Error ? e.message.slice(0, 120) : 'error' })
    return fallback
  }
}
