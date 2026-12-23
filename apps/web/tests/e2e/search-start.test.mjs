// MOCK-BACKED: an empty header search box offers the visitor's recent searches (this browser only) and the categories.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setupBrowserSuite, hydrated } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const panel = (page) => page.locator('[data-search-start]:visible')

describe('empty search box (mock-backed)', { skip: suite.skip }, () => {
  test('tablet: categories first; searches are remembered newest first, without duplicates, and can be cleared', async () => {
    const { page, errors } = await suite.open('/', { width: 1024, height: 768 })
    await hydrated(page, '#header-search')
    await page.click('#header-search')
    await panel(page).waitFor()
    assert.equal(await panel(page).getByText('Recent searches').count(), 0, 'no recent searches on a first visit')
    assert.ok(await panel(page).getByRole('link', { name: 'Kitchen & Dining' }).count() === 1, 'category shortcut')
    for (const q of ['bowl', 'leather', 'Bowl']) {
      await page.fill('#header-search', q); await page.press('#header-search', 'Enter')
      await page.waitForURL((u) => u.searchParams.get('q') === q)
    }
    await page.goto(suite.url + '/'); await hydrated(page, '#header-search'); await page.click('#header-search')
    const recent = panel(page).getByRole('list', { name: 'Recent searches' }).getByRole('link')
    assert.deepEqual((await recent.allInnerTexts()).map((x) => x.trim()), ['Bowl', 'leather'])
    await recent.nth(1).click(); await page.waitForURL((u) => u.searchParams.get('q') === 'leather')
    await page.fill('#header-search', ''); await panel(page).getByRole('button', { name: 'Clear' }).click()
    assert.equal(await panel(page).getByText('Recent searches').count(), 0)
    await page.keyboard.press('Escape'); await panel(page).waitFor({ state: 'detached' })
    // Typing two letters switches to live suggestions.
    await page.fill('#header-search', 'le'); await page.locator('#header-search-suggest').waitFor()
    assert.equal(await panel(page).count(), 0)
    assert.deepEqual(errors, [])
  })

  test('phone, Arabic: the panel fits the screen', async () => {
    const { page, errors } = await suite.open('/', { width: 390, height: 844 })
    await page.context().addCookies([{ name: 'vb_lang', value: 'ar', url: suite.url }])
    await page.goto(suite.url + '/'); await hydrated(page, 'header button[aria-controls="phone-search"]')
    await page.click('header button[aria-controls="phone-search"]')
    await panel(page).waitFor()
    assert.match(await panel(page).innerText(), /تصفح الفئات/)
    const box = await panel(page).boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= 390, 'inside the screen')
    assert.deepEqual(errors, [])
  })
})
