// MOCK-BACKED browser tests for review photos and the Verified purchase label (WP8, migration 0019): the review form on a
// delivered order (up to 3 photos, uploaded to POST /api/reviews/photos, then sent with the review) and the product page.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const calls = (method, path) => api.requests((r) => r.method === method && r.path === path)
// A valid 1×1 PNG: the browser re-encodes it (metadata stripped) before upload.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
const file = (name) => ({ name, mimeType: 'image/png', buffer: PNG })

describe('review photos (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole(null) })

  test('a buyer adds photos (at most 3), removes one, and posts the review with the rest', async () => {
    const { page } = await open('/orders/VB-FXR001?key=fixture-review-key')
    await hydrated(page, '[data-review-photo-picker]')
    const picker = page.locator('[data-review-photo-picker] input[type=file]')
    await picker.setInputFiles([file('a.png'), file('b.png')])
    await until(async () => (await page.locator('[data-review-photo-picker] li img').count()) === 2)
    // Only one more fits: a fourth file is not uploaded, and the picker is gone at 3.
    await picker.setInputFiles([file('c.png'), file('d.png')])
    await until(async () => (await page.locator('[data-review-photo-picker] li img').count()) === 3)
    assert.equal(calls('POST', '/api/reviews/photos').length, 3)
    assert.equal(await page.locator('[data-review-photo-picker] input[type=file]').count(), 0)
    await page.getByRole('button', { name: 'Remove photo 2' }).click()
    assert.equal(await page.locator('[data-review-photo-picker] li img').count(), 2)

    await page.getByRole('radio', { name: '5 stars' }).click()
    await page.getByRole('button', { name: 'Post review' }).click()
    await until(() => calls('POST', '/api/reviews').length === 1)
    const body = calls('POST', '/api/reviews')[0].body
    assert.equal(body.key, 'fixture-review-key')
    assert.equal(body.photos.length, 2)
    await until(async () => (await page.locator('[data-review-photo-picker]').count()) === 0)
  })

  test('a review without photos sends no photos field', async () => {
    const { page } = await open('/orders/VB-FXR001?key=fixture-review-key')
    await hydrated(page, '[data-review-photo-picker]')
    await page.getByRole('radio', { name: '4 stars' }).click()
    await page.getByRole('button', { name: 'Post review' }).click()
    await until(() => calls('POST', '/api/reviews').length === 1)
    assert.equal(Object.hasOwn(calls('POST', '/api/reviews')[0].body, 'photos'), false)
  })

  test('the product page shows the review photos and the Verified purchase label', async () => {
    const { page } = await open('/product/tenmoku-glazed-tea-bowl')
    await page.waitForSelector('[data-review-photos] img', { timeout: 10000 })
    assert.match(await text(page.locator('[data-verified-purchase]').first()), /Verified purchase/)
    const imgs = page.locator('[data-review-photos] img')
    assert.equal(await imgs.count(), 2)
    assert.equal(await imgs.first().getAttribute('alt'), 'Photo 1 from Sample R.’s review')
  })
})
