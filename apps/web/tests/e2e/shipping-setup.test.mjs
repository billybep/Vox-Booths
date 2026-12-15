// MOCK-BACKED browser tests for My Shop Dashboard › Shipping › Live carrier rates and labels (Shippo, migration 0022).
// Data: tests/support/fixture-api/shipping.mjs. No Shippo service is contacted.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const lastBody = (method, path) => api.requests((r) => r.method === method && r.path === path).at(-1)?.body

describe('seller shipping setup (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole('seller') })

  test('without Shippo the page explains that live rates are not on yet, and the flat-rate form still works', async () => {
    const { page, errors } = await open('/studio/shipping')
    await hydrated(page, '#live-rates-title')
    await until(async () => /aren’t switched on for the marketplace yet/.test(await text(page.locator('section[aria-labelledby=live-rates-title]'))))
    assert.equal(await page.locator('form[aria-label="Ship-from address"]').count(), 0)
    assert.deepEqual(errors, [])
  })

  test('a seller adds a ship-from address and a package size, then turns live rates on', async () => {
    api.setShipping({ available: true })
    const { page, errors } = await open('/studio/shipping')
    await hydrated(page, 'form[aria-label="Ship-from address"]')
    const live = page.locator('section[aria-labelledby=live-rates-title]')
    assert.match(await text(live), /First add your ship-from address, save a package size\./)

    const ship = page.locator('form[aria-label="Ship-from address"]')
    await ship.getByLabel('Name on the label').fill('Blue Ridge Clayworks')
    await ship.getByLabel('Street address').fill('12 Kiln Rd')
    await ship.getByLabel('City').fill('Asheville')
    await ship.getByLabel('State').fill('nc')
    await ship.getByLabel('ZIP').fill('28801')
    await ship.locator('button[type=submit]').click()
    await until(async () => /Ship-from address saved/.test(await text(live)))
    assert.deepEqual({ ...lastBody('PUT', '/api/seller/shipping/addresses/ship-from'), phone: undefined, line2: undefined },
      { name: 'Blue Ridge Clayworks', line1: '12 Kiln Rd', city: 'Asheville', state: 'NC', zip: '28801', isHomeAddress: false, homeAddressAcknowledged: false, phone: undefined, line2: undefined })

    const pkg = page.locator('form[aria-label="Add a package size"]')
    await pkg.getByLabel('Name').fill('Mug box')
    await pkg.getByLabel('Length (in)').fill('10.5')
    await pkg.getByLabel('Width (in)').fill('8')
    await pkg.getByLabel('Height (in)').fill('4')
    await pkg.getByLabel('Weight (lb)').fill('1')
    await pkg.getByLabel('Weight (oz)').fill('4')
    await pkg.locator('button[type=submit]').click()
    await until(async () => /Mug box/.test(await text(live)) && /10\.5 × 8 × 4 in · 1 lb 4 oz/.test(await text(live)))
    assert.deepEqual(lastBody('POST', '/api/seller/shipping/presets'), { name: 'Mug box', lengthTenthsIn: 105, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 20 })
    assert.match(await text(live), /Rates use your default package size\./)

    await live.getByText('Offer live carrier rates').click()
    await until(() => api.shippingState().liveRates === true)
    assert.deepEqual(lastBody('PUT', '/api/seller/shipping/live-rates'), { liveRates: true, defaultParcelPresetId: 'pkg_fx1' })
    await until(async () => (await live.getByRole('checkbox', { name: /Offer live carrier rates/ }).isChecked()))
    assert.deepEqual(errors, [])
  })

  test('a home return address needs the acknowledgement before it saves', async () => {
    api.setShipping({ available: true })
    const { page } = await open('/studio/shipping')
    await hydrated(page, 'form[aria-label="Return address"]')
    const ret = page.locator('form[aria-label="Return address"]')
    await ret.getByLabel('Name on the label').fill('Sam Maker')
    await ret.getByLabel('Street address').fill('3 Home Rd')
    await ret.getByLabel('City').fill('Asheville')
    await ret.getByLabel('State').fill('NC')
    await ret.getByLabel('ZIP').fill('28801')
    await ret.getByText('This is my home address').click()
    assert.match(await text(ret), /Buyers will see this address on every parcel/)
    await ret.locator('button[type=submit]').click()
    await until(async () => /Confirm that buyers will see this address/.test(await text(ret)))
    assert.equal(api.shippingState().addresses.return, undefined)
    await ret.getByText('I understand and want to use my home address').click()
    await ret.locator('button[type=submit]').click()
    await until(() => api.shippingState().addresses.return?.homeAddressAcknowledged === true)
    await until(async () => /Return address saved/.test(await text(page.locator('section[aria-labelledby=live-rates-title]'))))
    await page.waitForTimeout(300)
  })
})
