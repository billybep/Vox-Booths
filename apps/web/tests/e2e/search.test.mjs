// MOCK-BACKED browser tests for smarter search: type-ahead suggestions in the header and "Did you mean" on results.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite

describe('smarter search (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('seed'); api.setRole(null) })

  test('typing in the header search shows product suggestions that link to the item', async () => {
    const { page } = await open('/products', { width: 1180 }) // the header search box shows where the main nav is in the second row
    await hydrated(page, '#header-search')
    await page.locator('#header-search').fill('mug')
    const list = page.locator('#header-search-suggest')
    await list.waitFor()
    assert.match(await text(list), /Speckled Stoneware Mug/)
    assert.match(await text(list), /See all results for “mug”/)
    await list.getByRole('link', { name: /Speckled Stoneware Mug/ }).click()
    await page.waitForURL(/\/product\//)
  })

  test('a misspelled search shows the corrected results and the best-match order', async () => {
    const { page } = await open('/products?q=ceramc')
    await hydrated(page, 'h1')
    await page.locator('[role=status]:has-text("Showing results for")').waitFor()
    assert.match(await text(page.locator('main')), /Showing results for “ceramic”/)
    assert.equal(await page.getByLabel('Sort by').inputValue(), 'relevance')
    assert.ok(await page.locator('main a[href*="/product/"]').count() > 0)
  })
})
