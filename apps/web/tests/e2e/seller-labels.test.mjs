// MOCK-BACKED browser tests for My Shop Dashboard › Orders › Shipping label (Shippo; apps/api/src/routes/labels.ts).
// Data: tests/support/fixture-api/shipping.mjs. No Shippo service is contacted; the label PDF is a tiny fake document.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const card = (page) => page.locator('article[aria-labelledby="order-vo_sample_1"]')

function readyShop() {
  api.setShipping({ available: true })
  const st = api.shippingState()
  st.addresses.ship_from = { name: 'Blue Ridge Clayworks', line1: '12 Kiln Rd', line2: '', city: 'Asheville', state: 'NC', zip: '28801', phone: '', isHomeAddress: false, homeAddressAcknowledged: false, validated: true }
  st.presets.push({ id: 'pkg_fx_1', name: 'Mug box', lengthTenthsIn: 100, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 12 })
  st.defaultParcelPresetId = 'pkg_fx_1'
}

describe('seller shipping labels (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole('seller') })

  test('without Shippo the order card has no label button and works as before', async () => {
    const { page, errors } = await open('/studio/orders')
    await hydrated(page, 'article[aria-labelledby="order-vo_sample_1"]')
    await page.waitForLoadState('networkidle')
    assert.equal(await card(page).getByRole('button', { name: 'Buy a shipping label' }).count(), 0)
    assert.match(await text(card(page)), /You earn\s*\$70\.60/)
    assert.deepEqual(errors, [])
  })

  test('a seller without a ship-from address is pointed to Shipping settings', async () => {
    api.setShipping({ available: true })
    const { page } = await open('/studio/orders')
    await hydrated(page, 'article[aria-labelledby="order-vo_sample_1"]')
    await until(async () => /Buy shipping labels here once you add a ship-from address/.test(await text(card(page))))
  })

  test('get rates, see the payout after the label, buy, print, then void', async () => {
    readyShop()
    const { page, errors } = await open('/studio/orders')
    await hydrated(page, 'article[aria-labelledby="order-vo_sample_1"]')
    const c = card(page)
    await until(async () => (await c.getByRole('button', { name: 'Buy a shipping label' }).count()) === 1)
    await c.getByRole('button', { name: 'Buy a shipping label' }).click()
    await c.getByRole('button', { name: 'Get rates' }).click()
    await until(async () => (await c.locator('input[name="label-rate-vo_sample_1"]').count()) === 2)
    assert.ok(await c.getByLabel(/USPS Ground Advantage/).isChecked(), 'cheapest affordable rate preselected')
    assert.match(await text(c.getByTestId('label-summary')), /Buyer paid \$6\.00 shipping · Label \$5\.45 · Your payout after label \$65\.15/)
    await c.getByLabel(/UPS Ground/).check()
    assert.match(await text(c.getByTestId('label-summary')), /Label \$12\.10 · Your payout after label \$58\.50/)
    const rateBody = api.requests((r) => r.method === 'POST' && r.path === '/api/seller/orders/vo_sample_1/label-rates').at(-1).body
    assert.deepEqual(rateBody, { parcelPresetId: 'pkg_fx_1' })

    await c.getByRole('button', { name: /Buy label · \$12\.10/ }).click()
    await until(async () => /Label bought for vo_sample_1/.test(await text(page.locator('[role=status]').first())))
    const buyBody = api.requests((r) => r.method === 'POST' && r.path === '/api/seller/orders/vo_sample_1/labels').at(-1).body
    assert.deepEqual(Object.keys(buyBody).sort(), ['parcelPresetId', 'rateId'], 'never an amount from the browser')
    const after = card(page)
    await until(async () => /UPS Ground/.test(await text(after.locator('section[aria-label="Shipping label"]'))))
    assert.match(await text(after), /Shipping label\s*−\$12\.10/)
    assert.match(await text(after), /You earn\s*\$58\.50/)

    const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 5000 }).catch(() => null), after.getByRole('button', { name: 'Print label (PDF)' }).click()])
    await until(() => api.requests((r) => r.method === 'GET' && /^\/api\/seller\/shipments\/[^/]+\/label$/.test(r.path)).length === 1)
    await popup?.close()

    await after.getByRole('button', { name: 'Void label' }).click()
    await until(async () => /is voided and \$12\.10 is back in your payout/.test(await text(page.locator('[role=status]').first())))
    await until(async () => (await card(page).getByRole('button', { name: 'Buy a shipping label' }).count()) === 1)
    assert.match(await text(card(page)), /You earn\s*\$70\.60/)
    assert.deepEqual(errors, [])
  })

  test('a void the carrier refuses explains it and keeps the label', async () => {
    readyShop(); api.setShipping({ voidResult: 'error' })
    const { page } = await open('/studio/orders')
    await hydrated(page, 'article[aria-labelledby="order-vo_sample_1"]')
    const c = card(page)
    await until(async () => (await c.getByRole('button', { name: 'Buy a shipping label' }).count()) === 1)
    await c.getByRole('button', { name: 'Buy a shipping label' }).click()
    await c.getByRole('button', { name: 'Get rates' }).click()
    await until(async () => (await c.locator('input[name="label-rate-vo_sample_1"]').count()) === 2)
    await c.getByRole('button', { name: /Buy label/ }).click()
    const after = card(page)
    await until(async () => (await after.getByRole('button', { name: 'Void label' }).count()) === 1)
    await after.getByRole('button', { name: 'Void label' }).click()
    await until(async () => /carrier refused to void this label/.test(await text(after)))
    assert.equal(await after.getByRole('button', { name: 'Print label (PDF)' }).count(), 1)
  })
})
