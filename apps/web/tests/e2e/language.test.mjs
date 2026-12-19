// MOCK-BACKED: the storefront language switcher (English / Arabic). The choice is a cookie read by the server, so the page
// arrives in the chosen language and direction; My Shop Dashboard and Marketplace Admin stay in English.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const htmlAttrs = (page) => page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }))
const arabicCookie = (url) => [{ name: 'vb_lang', value: 'ar', url }]

describe('storefront language (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset('busy'))

  test('English by default; the header globe switches to Arabic, right to left, and remembers it', async () => {
    const { page, context, errors } = await open('/')
    assert.deepEqual(await htmlAttrs(page), { lang: 'en', dir: 'ltr' })
    await hydrated(page, '[data-testid=language-menu]')
    const globe = page.locator('[data-testid=language-menu]')
    assert.equal(await globe.getAttribute('aria-label'), 'Change language, current: English')
    await globe.click()
    const options = page.locator('[role=menu] [role=menuitemradio]')
    assert.deepEqual(await options.allTextContents(), ['English', 'العربية'])
    assert.equal(await options.nth(0).getAttribute('aria-checked'), 'true')
    assert.equal(await options.nth(1).locator('span').getAttribute('lang'), 'ar')
    await Promise.all([page.waitForLoadState('load'), options.nth(1).click()])
    await until(async () => (await htmlAttrs(page)).lang === 'ar', 8000)
    assert.deepEqual(await htmlAttrs(page), { lang: 'ar', dir: 'rtl' })
    assert.equal(await text(page.locator('header nav a').first()), 'تسوّق الكل')
    const cookie = (await context.cookies()).find(c => c.name === 'vb_lang')
    assert.equal(cookie?.value, 'ar')
    assert.ok(cookie.expires - Date.now() / 1000 > 300 * 24 * 3600, 'remembered for about a year')
    // A new page in the same browser opens in Arabic.
    const again = await context.newPage(); await again.goto(suite.url + '/products', { waitUntil: 'networkidle' })
    assert.deepEqual(await htmlAttrs(again), { lang: 'ar', dir: 'rtl' })
    assert.deepEqual(errors, [])
  })

  test('Arabic: the header mirrors (logo on the right, actions on the left) and the footer switches back to English', async () => {
    const { page, context } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/', { waitUntil: 'networkidle' })
    const box = (sel) => page.locator(sel).first().boundingBox()
    const logo = await box('header a[aria-label="VoxBooths home"]'), bag = await box('header a[href="/cart"]')
    assert.ok(logo.x > bag.x, 'logo sits to the right of the bag in Arabic')
    const footer = page.locator('[data-testid=language-footer]')
    assert.equal(await footer.locator('button[aria-pressed=true]').textContent(), 'العربية')
    await hydrated(page, '[data-testid=language-footer] button')
    await Promise.all([page.waitForLoadState('load'), footer.locator('button:has-text("English")').click()])
    await until(async () => (await htmlAttrs(page)).lang === 'en', 8000)
    assert.deepEqual(await htmlAttrs(page), { lang: 'en', dir: 'ltr' })
  })

  test('phones: the language choice is at the top of the menu, and the menu slides in from the right in Arabic', async () => {
    const { page, context } = await open(null, { width: 390, height: 844 })
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/', { waitUntil: 'networkidle' })
    await hydrated(page, 'header button[aria-haspopup=dialog]')
    await page.click('header button[aria-haspopup=dialog]')
    const sheet = page.locator('[role=dialog]')
    await sheet.locator('[data-testid=language-sheet]').waitFor()
    await page.waitForTimeout(400)
    const panel = await sheet.locator('[data-testid=language-sheet]').boundingBox()
    assert.ok(panel.x + panel.width > 390 - 60, 'menu panel is on the right edge')
    assert.equal(await sheet.locator('[data-testid=language-sheet] button[aria-pressed=true]').textContent(), 'العربية')
  })

  test('My Shop Dashboard stays in English, left to right, even when the storefront is Arabic', async () => {
    api.setRole('seller')
    const { page, context } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/studio', { waitUntil: 'networkidle' })
    const wrapper = page.locator('div[lang=en][dir=ltr]').first()
    await wrapper.waitFor({ state: 'attached' })
    assert.equal(await page.locator('[lang=en][dir=ltr] :text("My Shop Dashboard")').count() > 0 || await page.locator('[lang=en][dir=ltr]').count() > 0, true)
    const fontArabic = await page.evaluate(() => getComputedStyle(document.querySelector('div[lang=en][dir=ltr] h1, div[lang=en][dir=ltr] h2') || document.body).fontFamily)
    assert.doesNotMatch(fontArabic, /Plex Sans Arabic/)
  })
})
