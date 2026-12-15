// Stripe Tax behind a flag (lib/stripe-tax.ts). Synthetic fixtures only: Stripe is an in-memory fake, no network.
import { describe, expect, test } from 'bun:test'
import { readStripeTaxFlag, stripeTaxFor, type StripeCall } from '../src/lib/stripe-tax'

const shops = [{ shopId: 'shp_1', subtotalCents: 5000, shippingCents: 800 }, { shopId: 'shp_2', subtotalCents: 1999, shippingCents: 0 }]
const to = { line1: '1 Main St', city: 'Austin', state: 'TX', zip: '78701' }
const fake = (tax: (p: any) => number, over: (p: any) => any = () => ({})): { calls: any[]; stripe: StripeCall } => {
  const calls: any[] = []
  return { calls, stripe: async (path, params) => {
    calls.push({ path, params })
    const amount = params['line_items[0][amount]'] + params['shipping_cost[amount]'], t = tax(params)
    return { object: 'tax.calculation', id: 'taxcalc_' + calls.length, currency: 'usd', tax_amount_exclusive: t, amount_total: amount + t, ...over(params) }
  } }
}

describe('stripe tax', () => {
  test('flag reads only 1 or true', () => {
    expect(readStripeTaxFlag({ STRIPE_TAX_ENABLED: '1' })).toBe(true)
    expect(readStripeTaxFlag({ STRIPE_TAX_ENABLED: 'true' })).toBe(true)
    expect(readStripeTaxFlag({ STRIPE_TAX_ENABLED: 'yes' })).toBe(false)
    expect(readStripeTaxFlag({})).toBe(false)
  })

  test('one calculation per shop, integer cents, exclusive, US address', async () => {
    const f = fake((p) => Math.round((p['line_items[0][amount]'] + p['shipping_cost[amount]']) * 0.0825))
    const r = await stripeTaxFor(shops, to, { enabled: true, stripe: f.stripe })
    expect(r).toEqual({ source: 'stripe', taxCents: { shp_1: 479, shp_2: 165 }, calculationIds: { shp_1: 'taxcalc_1', shp_2: 'taxcalc_2' } })
    expect(f.calls.map((c) => c.path)).toEqual(['/tax/calculations', '/tax/calculations'])
    expect(f.calls[0].params).toMatchObject({ currency: 'usd', 'customer_details[address][country]': 'US', 'customer_details[address][state]': 'TX', 'customer_details[address][postal_code]': '78701',
      'line_items[0][amount]': 5000, 'line_items[0][tax_behavior]': 'exclusive', 'shipping_cost[amount]': 800 })
  })

  test('switched off, no Stripe, or no ZIP falls back without calling Stripe', async () => {
    const f = fake(() => 1)
    for (const [deps, dest] of [[{ enabled: false, stripe: f.stripe }, to], [{ enabled: true, stripe: null }, to], [{ enabled: true, stripe: f.stripe }, { state: 'TX' }]] as const)
      expect((await stripeTaxFor(shops, dest, deps)).source).toBe('fallback')
    expect(f.calls.length).toBe(0)
  })

  test('any odd answer or error falls back for the whole quote', async () => {
    const logs: any[] = []
    const cases: StripeCall[] = [
      fake(() => 10.5).stripe, // not integer cents
      fake(() => -1).stripe,
      fake(() => 10, () => ({ amount_total: 1 })).stripe, // total mismatch
      fake(() => 10, (p) => (p['line_items[0][reference]'] === 'shop:shp_2' ? { currency: 'eur' } : {})).stripe,
      async () => { throw new Error('timeout') },
    ]
    for (const stripe of cases) expect(await stripeTaxFor(shops, to, { enabled: true, stripe, log: (e) => logs.push(e) })).toEqual({ source: 'fallback', taxCents: {}, calculationIds: {} })
    expect(logs.every((l) => l.event === 'stripe_tax_fallback')).toBe(true)
  })
})

import { registerWalletDomain, walletDomain } from '../src/lib/wallet-domains'
describe('wallet domains (Apple Pay / Google Pay)', () => {
  test('accepts a public host or URL, refuses the rest', () => {
    expect(walletDomain('https://Vox-Booths-Web.netlify.app/path')).toBe('vox-booths-web.netlify.app')
    for (const bad of ['', 'localhost', 'http://localhost:3000', 'no_dots', '-bad.com', 'a b.com']) expect(() => walletDomain(bad)).toThrow()
  })
  test('reuses a registered domain, else creates one with an idempotency key', async () => {
    const calls: any[] = []
    const make = (has: boolean): StripeCall => async (path, params, method, o) => {
      calls.push({ path, params, method, key: o?.idempotencyKey })
      if (method === 'GET') return { data: has ? [{ id: 'pmd_1', domain_name: params.domain_name, apple_pay: { status: 'active' }, google_pay: { status: 'active' } }] : [] }
      return { id: 'pmd_2', domain_name: params.domain_name, apple_pay: { status: 'inactive' }, google_pay: { status: 'active' } }
    }
    expect(await registerWalletDomain('shop.example.com', make(true))).toEqual({ id: 'pmd_1', domain: 'shop.example.com', applePay: 'active', googlePay: 'active', created: false })
    expect(calls.length).toBe(1)
    expect(await registerWalletDomain('shop.example.com', make(false))).toMatchObject({ id: 'pmd_2', created: true, applePay: 'inactive' })
    expect(calls.at(-1)).toEqual({ path: '/payment_method_domains', params: { domain_name: 'shop.example.com', enabled: true }, method: 'POST', key: 'vbx-wallet-domain:shop.example.com' })
  })
})
