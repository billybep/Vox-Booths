// MOCK-BACKED: mini bag after Add to bag (dialog, focus, Escape, links), Recently viewed (product page, home, clear),
// and the empty bag's ideas (saved items, recently viewed, top rated). Phone and desktop, English and Arabic.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setupBrowserSuite, hydrated } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const shelves = (page) => page.locator('[data-shelf]').evaluateAll((n) => n.map((x) => x.getAttribute('data-shelf') + ':' + x.querySelectorAll('li').length))
const visit = async (page, slug) => { await page.goto(suite.url + '/product/' + slug); await hydrated(page, 'main button.vbx-btn') }

describe('mini bag and recently viewed (mock-backed)', { skip: suite.skip }, () => {
  test('desktop: Add to bag opens the mini bag; Escape closes it and focus returns; View bag goes to the bag', async () => {
    const { page, errors } = await suite.open('/product/hammered-brass-pour-over-stand', { width: 1280, height: 800 })
    await hydrated(page, 'main button.vbx-btn')
    const add = page.locator('main button.vbx-btn').filter({ visible: true }).first()
    await add.click()
    const dialog = page.getByRole('dialog', { name: 'Added to your bag' })
    await dialog.waitFor()
    assert.match((await dialog.innerText()).replace(/\s+/g, ' '), /Hammered Brass Pour-Over Stand Qty 1 · \$37\.00 Your bag has 1 item\./)
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'View bag', 'focus moves into the dialog')
    await page.waitForTimeout(450) // the slide-in animation
    const box = await dialog.boundingBox()
    assert.ok(box.x > 800 && Math.round(box.x + box.width) === 1280, 'slides in on the right')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => document.activeElement?.closest('main') !== null && document.activeElement?.tagName), 'BUTTON', 'focus back on the add button')
    await add.click(); await dialog.waitFor()
    assert.match(await dialog.innerText(), /Your bag has 2 items\./)
    await dialog.getByRole('link', { name: 'View bag' }).click()
    await page.waitForURL('**/cart'); await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
  })

  test('phone, Arabic: the mini bag rises from the bottom; Keep shopping closes it', async () => {
    const { page, errors } = await suite.open('/', { width: 390, height: 844 })
    await page.context().addCookies([{ name: 'vb_lang', value: 'ar', url: suite.url }])
    await visit(page, 'leather-key-fob')
    await page.locator('main button.vbx-btn').filter({ visible: true }).last().click()
    const dialog = page.getByRole('dialog', { name: 'أُضيف إلى حقيبتك' })
    await dialog.waitFor()
    await page.waitForTimeout(450) // the slide-in animation
    const box = await dialog.boundingBox()
    assert.equal(Math.round(box.width), 390); assert.ok(box.y > 200, 'bottom sheet')
    await dialog.getByRole('button', { name: 'متابعة التسوق' }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
  })

  test('recently viewed: product pages list the others; the home page lists them newest first and can clear them', async () => {
    const { page, errors } = await suite.open('/', { width: 1280, height: 800 })
    await hydrated(page, 'main')
    assert.deepEqual((await shelves(page)).filter((s) => s.startsWith('Recently')), [], 'nothing for a first visit')
    await visit(page, 'leather-key-fob')
    assert.deepEqual(await shelves(page), [], 'the product on screen is not listed')
    await visit(page, 'hammered-brass-pour-over-stand')
    await page.locator('[data-shelf="Recently viewed"] li').first().waitFor({ state: 'attached' }) // the listing loads after mount
    assert.deepEqual(await shelves(page), ['Recently viewed:1'])
    await page.goto(suite.url + '/'); await page.locator('[data-shelf="Recently viewed"] li').nth(1).waitFor({ state: 'attached' })
    const titles = await page.locator('[data-shelf="Recently viewed"] li h3').allTextContents()
    assert.deepEqual(titles.map((x) => x.trim()), ['Hammered Brass Pour-Over Stand', 'Leather Key Fob'])
    await page.locator('[data-shelf="Recently viewed"]').getByRole('button', { name: 'Clear' }).click()
    await page.locator('[data-shelf="Recently viewed"]').waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => localStorage.getItem('voxbazaar-recent-v1')), '[]')
    assert.deepEqual(errors, [])
  })

  test('empty bag: saved items, recently viewed and top rated; a first visit gets top rated only', async () => {
    const first = await suite.open('/cart', { width: 1280, height: 800 })
    await first.page.locator('[data-shelf="Top rated by buyers"] li').first().waitFor({ state: 'attached' })
    assert.deepEqual(await shelves(first.page), ['Top rated by buyers:4'])
    const { page, errors } = await suite.open('/', { width: 1280, height: 800 })
    await visit(page, 'leather-key-fob')
    await visit(page, 'hammered-brass-pour-over-stand')
    await page.locator('main button[aria-pressed]').first().click()
    await page.goto(suite.url + '/cart'); await page.locator('[data-shelf="Top rated by buyers"] li').first().waitFor({ state: 'attached' })
    await page.locator('[data-shelf="Recently viewed"] li').nth(1).waitFor({ state: 'attached' })
    assert.deepEqual(await shelves(page), ['Your saved items:1', 'Recently viewed:2', 'Top rated by buyers:4'])
    assert.deepEqual(errors, [])
  })
})
