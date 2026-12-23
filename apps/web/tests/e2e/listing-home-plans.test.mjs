// MOCK-BACKED: Shop All Load more on phones (page links stay on desktop), the home category row (every browse entry,
// listing photos where Marketplace Admin set none), the two plan cards on Open Your Shop, and the home "Loved by buyers"
// band (real counts; review cards only from the API's verified reviews).
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite
const cards = (page) => page.locator('main li[data-index]').count()

describe('listing, home and plans (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset())

  test('phone: Load more adds the next page under the first, keeps the place, and survives a reload; desktop keeps page links', async () => {
    const { page, errors } = await open('/products', { width: 390, height: 844 })
    await page.locator('[data-load-more] a').waitFor()
    assert.equal(await cards(page), 24)
    assert.equal((await page.locator('[data-load-more] p').innerText()).trim(), "You've viewed 24 of 30 items")
    assert.equal(await page.locator('nav[aria-label="Pages"]').count(), 0, 'no page links on phones')
    await page.locator('[data-load-more] a').scrollIntoViewIfNeeded()
    const y = await page.evaluate(() => scrollY)
    await page.locator('[data-load-more] a').click()
    await page.waitForFunction(() => document.querySelectorAll('main li[data-index]').length === 30)
    assert.equal(new URL(page.url()).searchParams.get('page'), '2')
    assert.ok(Math.abs((await page.evaluate(() => scrollY)) - y) < 400, 'the page does not jump')
    assert.equal(await page.evaluate(() => document.activeElement?.closest('li')?.dataset.index), '24', 'focus on the first new card')
    assert.equal(await page.locator('[data-load-more] a').count(), 0, 'no button once everything is shown')
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('main li[data-index]').length === 30)
    assert.deepEqual(errors, [])

    const desk = await open('/products', { width: 1280, height: 900 })
    await desk.page.locator('nav[aria-label="Pages"]').waitFor()
    assert.equal(await desk.page.locator('[data-load-more]').count(), 0)
  })

  test('home: the category row lists every browse entry, Personalized Gifts included, and uses a listing photo when no category photo is set', async () => {
    const { page, errors } = await open('/', { width: 1280, height: 800 })
    const row = page.locator('section[aria-labelledby="cat-title"] li')
    await page.waitForFunction(() => [...document.querySelectorAll('section[aria-labelledby="cat-title"] li')].some((l) => /Jewelry/.test(l.textContent) && l.querySelector('img')))
    const tiles = await row.evaluateAll((l) => l.map((x) => [x.textContent.trim(), x.querySelector('img')?.getAttribute('src') || null, x.querySelector('a').getAttribute('href')]))
    assert.deepEqual(tiles.map((t) => t[0]), ['Home & Living', 'Kitchen & Dining', 'Jewelry & Accessories', 'Art & Decor', 'Personalized Gifts'])
    assert.equal(tiles[2][1], '/images/products/dip-dyed-linen-scarf.webp', 'Jewelry: the photo of its listing (no category photo in the fixture)')
    assert.equal(tiles[4][2], '/products?tags=personalized')
    assert.deepEqual(errors, [])
  })

  test('Open Your Shop: two plan cards from the shared plan table; the Starter button moves to the form', async () => {
    const { page, errors } = await open('/sell', { width: 1280, height: 900 })
    const plans = page.locator('[data-plans] > li')
    await plans.first().waitFor()
    assert.equal(await plans.count(), 2)
    assert.match((await plans.nth(0).innerText()).replace(/\s+/g, ' '), /Every shop starts here Starter Booth \$0\.00 Free to open\. No credit card needed\./)
    assert.match((await plans.nth(1).innerText()).replace(/\s+/g, ' '), /Premium Booth \$19\.99 \/ month .*My Shop Dashboard › Plan/)
    await page.getByRole('button', { name: 'Open your shop free' }).click()
    await page.waitForFunction(() => document.activeElement?.id === 'shop-name')
    const phone = await open('/sell', { width: 390, height: 844 })
    await phone.page.locator('[data-plans] > li').first().waitFor()
    const [a, b] = await phone.page.locator('[data-plans] > li').evaluateAll((l) => l.map((x) => x.getBoundingClientRect()))
    assert.ok(b.top > a.bottom, 'stacked on phones')
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.deepEqual(errors, [])
  })

  test('home: "Loved by buyers" shows real counts, and review cards only when the API sends verified reviews', async () => {
    const first = await open('/', { width: 1280, height: 800 })
    const band = first.page.locator('[data-proof]')
    await band.waitFor()
    assert.match((await band.innerText()).replace(/\s+/g, ' '), /8 independent makers 30 handmade and vintage items 6 states with makers/)
    assert.doesNotMatch(await band.innerText(), /average rating/, 'no rating figure without enough reviews')
    assert.equal(await band.locator('figure').count(), 0)

    api.reset('busy')
    const { page, errors } = await open('/', { width: 390, height: 844 })
    await page.locator('[data-proof] figure').first().waitFor()
    assert.equal(await page.locator('[data-proof] figure').count(), 3)
    assert.match((await page.locator('[data-proof]').innerText()).replace(/\s+/g, ' '), /4\.8 average rating from 12 reviews/)
    assert.match(await page.locator('[data-proof] figure').first().innerText(), /Verified purchase[\s\S]*Sample A\./)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll on phones')
    assert.deepEqual(errors, [])
  })
})
