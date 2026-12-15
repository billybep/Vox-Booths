// MOCK-BACKED layout check: the main pages at phone (390), tablet (768) and desktop (1280) widths must not scroll
// horizontally. A failure names the page, the width, the overflow in pixels and the element sticking out furthest.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setupBrowserSuite } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite
const WIDTHS = [[390, 844], [768, 1024], [1280, 900]]

const PAGES = {
  public: ['/', '/products', '/product/tenmoku-glazed-tea-bowl', '/shop/blue-ridge-clayworks', '/shop/green-mountain-woodshop', '/makers', '/local', '/cart', '/checkout', '/sell',
    '/login', '/register', '/forgot-password', '/help/buyer-promise', '/help/seller-policy'],
  buyer: ['/account', '/account/messages', '/account/saved', '/account/following', '/orders/VB-FXA001'],
  seller: ['/studio', '/studio/products', '/studio/products/new', '/studio/products/prd_001', '/studio/orders', '/studio/booth', '/studio/shipping',
    '/studio/payouts', '/studio/verification', '/studio/messages', '/studio/reviews', '/studio/settings'],
  admin: ['/admin', '/admin/sellers', '/admin/products', '/admin/orders', '/admin/reports', '/admin/users', '/admin/categories', '/admin/finance',
    '/admin/settings', '/admin/audit'],
}

/**
 * Page overflow in px against the DEVICE width, plus the element whose right edge sticks out furthest (ignoring content
 * inside scroll boxes). With mobile emulation, as on a real phone, the browser widens the layout viewport to fit wide
 * content, so window.innerWidth would grow with the overflow and hide it.
 */
async function measure(page, deviceWidth) {
  return page.evaluate((width) => {
    const overflow = document.documentElement.scrollWidth - width
    let worst = null
    if (overflow > 1) {
      const scrollsX = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true } return false }
      for (const el of document.body.querySelectorAll('*')) {
        const r = el.getBoundingClientRect()
        if (r.width && r.right > width + 1 && !scrollsX(el) && (!worst || r.right > worst.right))
          worst = { right: Math.round(r.right), tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 90), text: (el.textContent || '').trim().slice(0, 40) }
      }
    }
    return { overflow, worst }
  }, deviceWidth)
}

describe('no horizontal page overflow at 390, 768 and 1280 px (mock-backed)', { skip: suite.skip }, () => {
  test('self-check: the measurement catches an element wider than the phone viewport', async () => {
    api.reset('busy'); api.setRole(null)
    const { page, context } = await open('/help/buyer-promise', { width: 390, height: 844 })
    await page.waitForLoadState('networkidle').catch(() => {})
    assert.ok((await measure(page, 390)).overflow <= 1, 'baseline has no overflow')
    await page.evaluate(() => { const d = document.createElement('div'); d.className = 'injected-wide'; d.style.width = '600px'; d.style.height = '10px'; document.querySelector('main')?.appendChild(d) })
    const { overflow, worst } = await measure(page, 390)
    assert.ok(overflow > 100, `overflow detected (${overflow}px)`); assert.match(worst?.cls || '', /injected-wide/)
    await context.close()
  })
  for (const [group, paths] of Object.entries(PAGES)) {
    test(`${group} pages`, async () => {
      api.reset('busy'); api.setRole(group === 'public' ? null : group)
      const problems = []
      for (const [width, height] of WIDTHS) {
        for (const path of paths) {
          const { page, context } = await open(path, { width, height })
          await page.waitForLoadState('networkidle').catch(() => {})
          await page.waitForTimeout(250)
          const landed = new URL(page.url()).pathname
          if (landed !== path) problems.push(`${width}px ${path}: redirected to ${landed}, so the page itself was not checked`)
          const { overflow, worst } = await measure(page, width)
          if (overflow > 1) problems.push(`${width}px ${path}: ${overflow}px wider than the viewport` + (worst ? `; furthest: <${worst.tag} class="${worst.cls}"> "${worst.text}" ends at ${worst.right}px` : ''))
          await context.close()
        }
      }
      assert.deepEqual(problems, [], problems.join('\n'))
    }, { timeout: 240_000 })
  }
})
