// MOCK-BACKED browser tests for the storefront chrome: header, phone slide-out menu, footer and phone bottom nav.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite

const activeLabel = (page) => page.evaluate(() => { const el = document.activeElement; return el ? (el.getAttribute('aria-label') || el.textContent || '').trim() : '' })

describe('storefront chrome (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset('busy'))

  test('desktop header: official nav, search, Saved, Bag, Sign in and Open Your Shop', async () => {
    const { page, errors } = await open('/', { width: 1440, height: 900 })
    const main = page.locator('header nav[aria-label="Main"]')
    assert.deepEqual(await main.locator('a').allTextContents(), ['Shop All', 'Bazaar Days', 'Meet the Makers', 'Shop Local Makers'])
    assert.equal(await main.locator('a:has-text("Bazaar Days")').getAttribute('href'), '/bazaar-days')
    // At 1440 the four English nav links leave too little room for the search box, so it is the search icon.
    assert.equal(await page.locator('header #header-search').isVisible(), false, 'no search box squeezed next to the nav')
    assert.ok(await page.locator('header button[aria-label="Open search"]').isVisible(), 'search icon at 1440')
    assert.ok(await page.locator('header a[href="/account/saved"]').isVisible())
    assert.ok(await page.locator('header a[href="/cart"]').isVisible())
    assert.ok(await page.locator('header a[href="/login"]:has-text("Sign in")').isVisible())
    assert.ok(await page.locator('header a[href="/sell"]:has-text("Open Your Shop")').isVisible())
    assert.ok(await page.locator('header nav[aria-label="Shop by category"] a').count() > 0, 'categories stay in the second row')
    assert.equal(await page.locator('nav[aria-label="Mobile navigation"]').isVisible(), false, 'no bottom nav on desktop')
    assert.deepEqual(errors, [])
  })

  test('desktop header: the search never covers the main nav; it is a box where it fits, else an icon that opens a search row', async () => {
    for (const width of [1280, 1440, 1920]) {
      const { page } = await open('/', { width, height: 900 })
      await hydrated(page, 'header button[aria-label="Open search"]')
      const box = await page.locator('header #header-search').isVisible()
      if (box) {
        const [nav, form] = await Promise.all(['header nav[aria-label="Main"]', 'header form[role=search]'].map((s) => page.locator(s).first().boundingBox()))
        assert.ok(nav.x + nav.width <= form.x, `search box starts after the nav at ${width}`)
      }
      await page.click('header button[aria-label="Open search"]')
      assert.ok(await until(() => page.evaluate(() => document.activeElement?.id === 'header-search-phone')), `search row opens at ${width}`)
      await page.fill('#header-search-phone', 'bowl'); await page.keyboard.press('Enter')
      assert.ok(await until(() => new URL(page.url()).searchParams.get('q') === 'bowl'))
    }
    // Where the main nav sits in the second row (1180), the search box stays in the header.
    const { page } = await open('/', { width: 1180, height: 900 })
    assert.ok(await page.locator('header #header-search').isVisible(), 'search box at 1180')
  })

  test('tablet header: the main nav moves to the second row, categories stay', async () => {
    const { page } = await open('/', { width: 768, height: 1024 })
    assert.equal(await page.locator('header nav[aria-label="Main"]').isVisible(), false)
    const row = page.locator('header nav[aria-label="Shop by category"]')
    for (const name of ['Shop All', 'Bazaar Days', 'Meet the Makers', 'Shop Local Makers']) assert.ok(await row.locator(`a:has-text("${name}")`).first().isVisible(), name)
    assert.ok(await page.locator('header #header-search').isVisible())
    assert.equal(await page.locator('nav[aria-label="Mobile navigation"]').isVisible(), false, 'no bottom nav at 768')
  })

  test('phone menu: opens, traps focus, links reachable by keyboard, Esc closes and returns focus', async () => {
    const { page, errors } = await open('/', { width: 390, height: 844 })
    await hydrated(page, 'header button[aria-label="Open menu"]')
    // Phone header: menu, logo, search, Bag.
    for (const sel of ['button[aria-label="Open menu"]', 'a[aria-label="VoxBooths home"]', 'button[aria-label="Open search"]', 'a[href="/cart"]']) assert.ok(await page.locator('header ' + sel).isVisible(), sel)
    const before = await page.evaluate(() => document.documentElement.scrollWidth + 'x' + document.querySelector('main').getBoundingClientRect().top)
    await page.click('header button[aria-label="Open menu"]')
    const dialog = page.locator('[role=dialog][aria-label="Menu"]')
    await dialog.waitFor({ state: 'visible' })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth + 'x' + document.querySelector('main').getBoundingClientRect().top), before, 'opening the menu does not shift the page')
    assert.equal(await page.locator('header button[aria-label="Open menu"]').getAttribute('aria-expanded'), 'true')
    assert.ok(await until(() => page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))), 'focus moves into the menu')
    // Every nav link is reachable with Tab, and Tab never leaves the dialog.
    const wanted = ['Shop All', 'Bazaar Days', 'Meet the Makers', 'Shop Local Makers', 'My Orders', 'Saved items', 'Open Your Shop', 'Buyer Promise']
    const seen = new Set(), count = await dialog.locator('a[href], button').count()
    for (let i = 0; i < count + 2; i++) {
      await page.keyboard.press('Tab')
      assert.ok(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]')), 'focus stays in the menu')
      seen.add(await activeLabel(page))
    }
    for (const name of wanted) assert.ok(seen.has(name), `${name} reachable by keyboard`)
    await page.keyboard.press('Shift+Tab')
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]')), 'Shift+Tab stays in the menu')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await activeLabel(page), 'Open menu', 'focus returns to the menu button')
    assert.equal(await page.evaluate(() => document.body.style.overflow), '', 'page scroll unlocked')
    assert.deepEqual(errors, [])
  })

  test('phone menu: a link navigates and closes the menu', async () => {
    const { page } = await open('/', { width: 390, height: 844 })
    await hydrated(page, 'header button[aria-label="Open menu"]')
    await page.click('header button[aria-label="Open menu"]')
    await page.locator('[role=dialog][aria-label="Menu"] a:has-text("Meet the Makers")').click()
    assert.ok(await until(() => new URL(page.url()).pathname === '/makers'))
    await page.locator('[role=dialog][aria-label="Menu"]').waitFor({ state: 'detached' })
  })

  test('phone search: the search button reveals a focused search field', async () => {
    const { page } = await open('/', { width: 390, height: 844 })
    await hydrated(page, 'header button[aria-label="Open search"]')
    assert.equal(await page.locator('#header-search-phone').count(), 0)
    await page.click('header button[aria-label="Open search"]')
    assert.ok(await until(() => page.evaluate(() => document.activeElement?.id === 'header-search-phone')))
    await page.fill('#header-search-phone', 'bowl'); await page.keyboard.press('Enter')
    assert.ok(await until(() => new URL(page.url()).searchParams.get('q') === 'bowl'))
  })

  test('phone bottom nav: Home, Shop, Live, Saved, Account; active state; Live goes to Open now', async () => {
    const { page, errors } = await open('/', { width: 390, height: 844 })
    const nav = page.locator('nav[aria-label="Mobile navigation"]')
    assert.ok(await nav.isVisible())
    assert.deepEqual((await nav.locator('a').allTextContents()).map((s) => s.trim()), ['Home', 'Shop', 'Live', 'Saved', 'Account'])
    assert.deepEqual(await nav.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href'))), ['/', '/products', '/#open-now', '/account/saved', '/account'])
    assert.equal(await nav.locator('a[aria-current=page]').textContent(), 'Home')
    assert.ok(await page.locator('#open-now').count(), 'the homepage has the Open now section')
    // Sticky with safe-area padding, and the footer leaves room so nothing ends up under it.
    const box = await nav.boundingBox()
    assert.equal(Math.round(box.y + box.height), 844)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    const gap = await page.evaluate(() => { const f = document.querySelector('footer').getBoundingClientRect(), n = document.querySelector('nav[aria-label="Mobile navigation"]').getBoundingClientRect(); const last = [...document.querySelectorAll('footer a, footer span')].pop().getBoundingClientRect(); return n.top - last.bottom })
    assert.ok(gap >= 0, `the last footer line is above the bottom nav (gap ${gap}px)`)
    await nav.locator('a:has-text("Shop")').click()
    assert.ok(await until(() => new URL(page.url()).pathname === '/products'))
    assert.ok(await until(async () => (await nav.locator('a[aria-current=page]').textContent()) === 'Shop'), 'Shop is active on /products')
    assert.deepEqual(errors, [])
  })

  test('bottom nav: not on product pages (sticky buy bar), not at 640px and wider', async () => {
    const product = await open('/product/tenmoku-glazed-tea-bowl', { width: 390, height: 844 })
    assert.equal(await product.page.locator('nav[aria-label="Mobile navigation"]').count(), 0)
    const wide = await open('/', { width: 640, height: 900 })
    assert.equal(await wide.page.locator('nav[aria-label="Mobile navigation"]').isVisible(), false)
  })

  test('footer: dark, every column and existing link, payment chips, United States · USD', async () => {
    const { page } = await open('/', { width: 1440, height: 900 })
    const footer = page.locator('footer')
    assert.equal(await footer.evaluate((f) => getComputedStyle(f).backgroundColor), 'rgb(11, 26, 48)')
    assert.deepEqual(await footer.locator('h2').allTextContents(), ['Shop', 'Sell', 'Help', 'Account'])
    for (const path of ['/products', '/bazaar-days', '/makers', '/local', '/sell', '/sell#founding', '/help/seller-policy', '/studio', '/help/buyer-promise', '/help/shipping-returns',
      '/help/prohibited-items', '/help/report', '/help/contact', '/help/terms', '/help/privacy', '/help/about', '/login', '/register', '/account'])
      assert.ok(await footer.locator(`a[href="${path}"]`).count(), `footer links to ${path}`)
    assert.deepEqual(await footer.locator('ul[aria-label="Payment methods"] li').allTextContents(), ['Visa', 'Mastercard', 'Amex', 'Apple Pay', 'Google Pay'])
    assert.match(await text(footer), /United States · USD/)
    assert.match(await text(footer), /© \d{4} VoxBooths/)
    assert.ok(await footer.locator('a[aria-label="VoxBooths home"] img').count(), 'V mark on dark')
    const phone = await open('/', { width: 390, height: 844 })
    const cols = await phone.page.locator('footer h2').evaluateAll((hs) => hs.map((h) => Math.round(h.getBoundingClientRect().left)))
    assert.equal(new Set(cols).size, 2, 'phone footer is a 2-column grid')
  })
})
