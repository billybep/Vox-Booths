// MOCK-BACKED browser tests for live carrier rates at checkout (Shippo, migration 0022; apps/api/src/lib/live-rates.ts).
// Data: tests/support/fixture-api/shipping.mjs. No Shippo service is contacted and no payment is completed.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const BAG_KEY = 'voxbazaar-bag-v2'
const line = (productId, slug) => ({ productId, slug, variant: null, personalization: null, quantity: 1, key: productId })
// Blue Ridge Clayworks (flat $6.00, offers live rates) and Loom & Thread (flat $7.00, no live rates).
const BAG = { items: [line('prd_001', 'tenmoku-glazed-tea-bowl'), line('prd_012', 'indigo-hand-dyed-table-runner')], delivery: {} }
const RATES = { shp_blueridge: [{ carrier: 'UPS', service: 'Ground', amountCents: 1210, estimatedDays: 3 }, { carrier: 'USPS', service: 'Ground Advantage', amountCents: 545, estimatedDays: 4 }] }
const lastQuote = () => api.requests((r) => r.path === '/api/checkout/quote').at(-1)?.body

async function fillAddress(page) {
  for (const [label, value] of [['Email', 'buyer.a@example.com'], ['Full name', 'Avery Buyer'], ['Street address', '1 Example St'], ['City', 'Richmond'], ['ZIP', '23219']]) await page.getByLabel(label, { exact: false }).first().fill(value)
  await page.locator('form.vb-commerce-columns select').first().selectOption('VA')
}

describe('live carrier rates at checkout (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setShipping({ checkoutRates: RATES }) })

  test('a full address brings per-shop carrier choices; the cheapest is selected and the choice is sent as a quote id only', async () => {
    const { page, errors } = await open('/checkout', { storage: { [BAG_KEY]: BAG } })
    await hydrated(page, 'form.vb-commerce-columns button[type=submit]')
    assert.equal(await page.locator('[data-testid=rates-shp_blueridge]').count(), 0, 'no rates before a street address')
    await fillAddress(page)
    const rates = page.locator('[data-testid=rates-shp_blueridge]')
    await until(async () => (await rates.count()) === 1, 6000)
    assert.equal(await page.locator('[data-testid=rates-shp_loom]').count(), 0, 'a shop without live rates keeps its flat rate')
    assert.equal(await rates.locator('input[type=radio]').count(), 2)
    assert.ok(await rates.getByLabel(/USPS Ground Advantage/).isChecked(), 'cheapest selected')
    assert.match(await text(page.locator('.vb-commerce-summary')), /\$33\.45/)
    assert.equal(lastQuote().destination.line1, '1 Example St')

    await rates.getByLabel(/UPS Ground/).check()
    await until(() => lastQuote()?.shipping?.shp_blueridge?.quoteId?.endsWith('_0'))
    await until(async () => /\$40\.10/.test(await text(page.locator('.vb-commerce-summary'))))

    await page.locator('form.vb-commerce-columns button[type=submit]').first().click()
    await until(() => api.requests((r) => r.method === 'POST' && r.path === '/api/orders').length === 1)
    const order = api.requests((r) => r.method === 'POST' && r.path === '/api/orders').at(-1).body
    assert.deepEqual(Object.keys(order.shipping), ['shp_blueridge'])
    assert.deepEqual(Object.keys(order.shipping.shp_blueridge), ['quoteId'], 'never an amount from the browser')
    await until(async () => /Your bag is saved/.test(await text(page.locator('.vb-form-error'))))
    assert.deepEqual(errors, [])
  })

  test('an expired rate at order time loads fresh rates and explains it', async () => {
    api.setShipping({ orderRateError: 'SHIPPING_RATE_EXPIRED' })
    const { page, errors } = await open('/checkout', { storage: { [BAG_KEY]: BAG } })
    await hydrated(page, 'form.vb-commerce-columns button[type=submit]')
    await fillAddress(page)
    const rates = page.locator('[data-testid=rates-shp_blueridge]')
    await until(async () => (await rates.count()) === 1, 6000)
    const before = await rates.locator('input[type=radio]').first().evaluate((el) => el.closest('label').textContent)
    const quotes = api.requests((r) => r.path === '/api/checkout/quote').length
    await page.locator('form.vb-commerce-columns button[type=submit]').first().click()
    await until(async () => /A shipping rate you chose has expired/.test(await text(page.locator('.vb-form-error'))))
    await until(() => api.requests((r) => r.path === '/api/checkout/quote').length > quotes, 6000)
    await until(async () => (await rates.count()) === 1 && (await rates.locator('input:checked').count()) === 1)
    assert.ok(before)
    // The second attempt uses the new rate generation and reaches the payments-off answer.
    await page.locator('form.vb-commerce-columns button[type=submit]').first().click()
    await until(() => api.requests((r) => r.method === 'POST' && r.path === '/api/orders').length === 2)
    const [first, second] = api.shippingState().orderShipping
    assert.notEqual(first.shp_blueridge.quoteId, second.shp_blueridge.quoteId)
    await until(async () => /Your bag is saved/.test(await text(page.locator('.vb-form-error'))))
    assert.deepEqual(errors, [])
  })

  test('local pickup never shows carrier rates', async () => {
    const { page } = await open('/checkout', { storage: { [BAG_KEY]: { ...BAG, delivery: { shp_blueridge: 'pickup' } } } })
    await hydrated(page, 'form.vb-commerce-columns button[type=submit]')
    await fillAddress(page)
    await until(() => lastQuote()?.destination?.line1 === '1 Example St', 6000)
    await page.waitForLoadState('networkidle')
    assert.equal(await page.locator('[data-testid=rates-shp_blueridge]').count(), 0)
  })
})
