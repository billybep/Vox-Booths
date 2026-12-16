// MOCK-BACKED browser tests for sales insights on My Shop Dashboard and Marketplace Admin (numbers come from the API).
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite

describe('sales insights (mock-backed)', { skip: suite.skip }, () => {
  test('the seller sees 30-day sales, weekly bars and top products', async () => {
    api.reset('busy'); api.setRole('seller')
    const { page } = await open('/studio')
    await hydrated(page, 'h1')
    await page.locator('text=Sales insights').first().waitFor()
    const body = await text(page.locator('main'))
    assert.match(body, /\$98\.00/); assert.match(body, /\+100% vs the 30 days before/); assert.match(body, /Speckled Stoneware Mug, 14 oz/)
    assert.equal(await page.locator('table caption:has-text("Weekly sales")').count(), 1)
  })
  test('staff also see top makers', async () => {
    api.reset('busy'); api.setRole('admin')
    const { page } = await open('/admin')
    await hydrated(page, 'h1')
    await page.locator('text=Top makers, last 30 days').first().waitFor()
    assert.match(await text(page.locator('main')), /Blue Ridge Clayworks/)
  })
})
