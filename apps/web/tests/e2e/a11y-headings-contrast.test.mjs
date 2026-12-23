// MOCK-BACKED: review point 23. Heading order (an h2 before the card h3s on Shop All and Meet the Makers, an h1 on
// sign-in at phone width), star ratings exposed as images with a label, and WCAG AA contrast (4.5:1) for small text
// that failed before: the muted note on Open Your Shop, the Bazaar Days eyebrow and booth kickers in the dark theme.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setupBrowserSuite } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { open } = suite

const headings = (page) => page.locator('main h1, main h2, main h3').evaluateAll((l) => l.map((h) => Number(h.tagName[1])))
// Contrast of an element's text against the first opaque background behind it (WCAG relative luminance).
const contrast = (page, selector) => page.locator(selector).first().evaluate((el) => {
  const rgb = (c) => { const ctx = document.createElement('canvas').getContext('2d'); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data] }
  const lum = ([r, g, b]) => [r, g, b].map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0)
  let bg = el; while (bg && rgb(getComputedStyle(bg).backgroundColor)[3] < 255) bg = bg.parentElement
  const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(rgb(getComputedStyle(bg || document.body).backgroundColor))]
  return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100
})
const noSkips = (levels) => levels.every((l, i) => i === 0 || l <= levels[i - 1] + 1)

describe('headings and contrast (mock-backed)', { skip: suite.skip }, () => {
  test('Shop All and Meet the Makers: no heading level is skipped before the cards', async () => {
    for (const path of ['/products', '/makers']) {
      const { page } = await open(path, { width: 1280, height: 900 })
      await page.locator('main article h3').first().waitFor()
      const levels = await headings(page)
      assert.equal(levels[0], 1, path); assert.ok(noSkips(levels), `${path}: ${levels.join(',')}`)
    }
  })

  test('sign-in on a phone has an h1 (the brand panel is hidden there)', async () => {
    const { page } = await open('/login', { width: 390, height: 844 })
    await page.locator('.vx-auth-heading h1').waitFor()
    assert.equal(await page.locator('h1:visible').count(), 1)
    assert.equal(await page.locator('.vx-auth-heading h1').innerText(), 'Welcome back')
  })

  test('star ratings are images with a label', async () => {
    const { page } = await open('/product/tenmoku-glazed-tea-bowl', { width: 1280, height: 900 })
    const stars = page.locator('.vb-stars').first()
    await stars.waitFor({ state: 'attached' })
    assert.equal(await stars.getAttribute('role'), 'img')
    assert.match(await stars.getAttribute('aria-label'), /^Rated \d/)
  })

  test('small text reaches 4.5:1: Open Your Shop note (light), Bazaar Days eyebrow and booth kickers (dark)', async () => {
    const sell = await open('/sell', { width: 1280, height: 900 })
    await sell.page.locator('.vb-commerce-muted').first().waitFor()
    assert.ok(await contrast(sell.page, '.vb-commerce-muted') >= 4.5)
    const dark = { width: 1280, height: 900, colorScheme: 'dark' }
    const days = await open('/bazaar-days', dark)
    const eyebrow = 'main p.uppercase.tracking-wide'
    await days.page.locator(eyebrow).first().waitFor()
    assert.ok(await contrast(days.page, eyebrow) >= 4.5, 'Bazaar Days eyebrow')
    const booth = await open('/shop/blue-ridge-clayworks', dark)
    await booth.page.locator('#policies > p').first().waitFor()
    for (const sel of ['#policies > p', '#reviews > p']) assert.ok(await contrast(booth.page, sel) >= 4.5, sel)
  })
})
