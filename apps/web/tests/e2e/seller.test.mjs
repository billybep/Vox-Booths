// MOCK-BACKED browser tests for My Shop Dashboard (production build of apps/web + in-memory fixture API, signed in as
// Seller A). Each error case also checks that no success message appears. Request bodies are checked against the
// committed backend contract (tests/contract).
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'
import { requestProblems } from '../support/contract.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const lastBody = (method, path) => api.requests((r) => r.method === method && r.path === path).at(-1)?.body
const saveEditor = async (page) => { await page.locator('form button[type=submit]:visible').first().click(); await page.waitForTimeout(700) }
const successShown = (page, words) => page.locator(`[role=status]:has-text("${words}")`).count()
const SHOP_SUSPENDED = 'Your shop is suspended. This action isn’t available right now.'

describe('seller dashboard (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole('seller') })

  test('the booth editor saves, and a suspended shop sees the API message with no success', async () => {
    const { page } = await open('/studio/booth')
    await hydrated(page, 'form button[type=submit]')
    await saveEditor(page)
    assert.ok(await successShown(page, 'Booth saved') > 0, 'saved')
    api.failNext('PUT', '/api/seller/shop', 403, 'SHOP_NOT_ACTIVE', SHOP_SUSPENDED)
    await saveEditor(page)
    assert.equal(await text(page.locator('#booth-alert [role=alert]')), SHOP_SUSPENDED)
    assert.equal(await successShown(page, 'Booth saved'), 0)
  })

  test('creating a product sends no version; the API contract is respected', async () => {
    const { page } = await open('/studio/products/new')
    await hydrated(page, 'form button[type=submit]')
    await page.getByLabel('Title (required)').fill('Test listing from the suite')
    await page.getByLabel('Category (required)').selectOption({ index: 1 })
    await page.getByLabel('Price (required)').fill('25')
    await saveEditor(page)
    const body = lastBody('POST', '/api/seller/products')
    assert.deepEqual(requestProblems('productCreate', body), [])
    await until(() => /^\/studio\/products\/prd_new_/.test(new URL(page.url()).pathname))
    assert.ok(await successShown(page, 'Product saved') > 0)
  })

  test('publishing needs 3 photos: the API error shows, and the listing can be saved as a draft', async () => {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const { page } = await open('/studio/products/new')
    await hydrated(page, 'form button[type=submit]')
    await page.getByLabel('Title (required)').fill('Photo rule listing')
    await page.getByLabel('Category (required)').selectOption({ index: 1 })
    await page.getByLabel('Price (required)').fill('25')
    await page.locator('input[type=file][accept^="image"]').setInputFiles({ name: 'one.png', mimeType: 'image/png', buffer: PNG })
    assert.ok(await until(async () => (await text(page.locator('[data-photo-count]'))) === '1 of 3 needed to publish'), 'upload counted')
    await saveEditor(page)
    assert.match(await text(page.locator('form')), /Add at least 3 photos to publish \(you have 1\)\. You can save it as a draft for now\./)
    assert.equal(await successShown(page, 'Product saved'), 0)
    await page.locator('input[name=product-status][value=draft]').check()
    assert.equal(await text(page.locator('[data-photo-count]')), '1 of 8 photos')
    await saveEditor(page)
    await until(() => /^\/studio\/products\/prd_new_/.test(new URL(page.url()).pathname))
    assert.equal(lastBody('POST', '/api/seller/products').status, 'draft')
  })

  test('editing sends the loaded version, and variant stock goes with it', async () => {
    const { page } = await open('/studio/products/prd_001')
    const loaded = api.product('prd_001').updatedAt
    await hydrated(page, 'form button[type=submit]')
    await page.getByLabel('This product comes in different options').check()
    await page.fill('#opt-0-label', 'Small'); await page.fill('#opt-0-stock', '4')
    await page.click('button:has-text("Add option")'); await page.fill('#opt-1-label', 'Large'); await page.fill('#opt-1-stock', '2')
    await saveEditor(page)
    const body = lastBody('PUT', '/api/seller/products/prd_001')
    assert.deepEqual(requestProblems('productUpdate', body), [])
    assert.equal(body.updatedAt, loaded, 'the version as loaded, not a new timestamp')
    assert.deepEqual(body.variants.options.map((o) => [o.label, o.stock]), [['Small', 4], ['Large', 2]])
    assert.ok(await successShown(page, 'Product saved') > 0)
    const afterFirst = api.product('prd_001').updatedAt
    await saveEditor(page)
    assert.equal(lastBody('PUT', '/api/seller/products/prd_001').updatedAt, afterFirst, 'the next save sends the version the server returned')
  })

  test('a stale edit gets 409 PRODUCT_CHANGED, keeps the seller’s edits and overwrites nothing', async () => {
    const { page } = await open('/studio/products/prd_002')
    await hydrated(page, 'form button[type=submit]')
    await page.getByLabel('Title (required)').fill('Edited title')
    const sold = api.sell('prd_002')
    await saveEditor(page)
    assert.equal(await text(page.locator('#editor-alert b')), 'This listing changed since you opened it')
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'editor-alert')
    assert.equal(api.product('prd_002').stock, sold.stock, 'stock not overwritten')
    assert.notEqual(api.product('prd_002').title, 'Edited title')
    assert.equal(await page.getByLabel('Title (required)').inputValue(), 'Edited title', 'edits kept on screen')
    assert.equal(await successShown(page, 'Product saved'), 0)
    await page.click('#editor-alert button:has-text("Load latest version")')
    await until(async () => (await page.getByLabel('Title (required)').inputValue()) !== 'Edited title')
    await saveEditor(page)
    assert.ok(await successShown(page, 'Product saved') > 0, 'saves after loading the latest version')
  })

  test('an edit without a loaded version is never sent', async () => {
    api.setNoVersion(true)
    const { page } = await open('/studio/products/prd_003')
    await hydrated(page, 'form button[type=submit]')
    api.clearRequests(); await saveEditor(page)
    assert.equal(api.requests((r) => r.method === 'PUT').length, 0)
    assert.equal(await text(page.locator('#editor-alert b')), 'This listing needs to be reloaded')
  })

  test('a suspended shop cannot save a product, and is told why', async () => {
    const { page } = await open('/studio/products/prd_001')
    await hydrated(page, 'form button[type=submit]')
    api.failNext('PUT', '/api/seller/products/', 403, 'SHOP_NOT_ACTIVE', SHOP_SUSPENDED)
    await saveEditor(page)
    assert.equal(await text(page.locator('#editor-alert [role=alert]')), SHOP_SUSPENDED)
    assert.equal(await successShown(page, 'Product saved'), 0)
  })

  test('shipping an order needs tracking (field error from the API)', async () => {
    const { page } = await open('/studio/orders')
    const card = page.locator('article:has-text("vo_sample_1")')
    await hydrated(page, 'main article button')
    await card.locator('button:has-text("shipped"), button:has-text("Shipped")').first().click(); await page.waitForTimeout(600)
    assert.match(await text(card.locator('[role=alert]')), /tracking/i)
    assert.deepEqual(requestProblems('sellerOrderUpdate', lastBody('PATCH', '/api/seller/orders/vo_sample_1')), [])
    assert.match(await text(card.locator('header')), /Awaiting shipment/)
  })

  test('cancellation: an unconfirmed refund leaves the order open; a confirmed one says the buyer was refunded', async () => {
    const { page } = await open('/studio/orders')
    const card = page.locator('article:has-text("vo_sample_1")')
    await hydrated(page, 'main article button')
    api.failNext('PATCH', '/api/seller/orders/vo_sample_1', 502, 'REFUND_REQUIRES_RECONCILIATION', 'The refund outcome must be reconciled before another attempt.')
    await card.locator('button:has-text("Cancel order")').click()
    assert.match(await text(page.locator('[role=alertdialog] p')), /refunded in full/)
    await page.locator('[role=alertdialog] button.vbx-btn').click(); await page.waitForTimeout(600)
    assert.match(await text(card.locator('[role=alert]')), /has not been cancelled/)
    assert.match(await text(card.locator('header')), /Awaiting shipment/)
    assert.equal(await text(page.locator('p[role=status]')), '', 'no success notice')
    await card.locator('button:has-text("Cancel order")').click(); await page.locator('[role=alertdialog] button.vbx-btn').click(); await page.waitForTimeout(600)
    assert.equal(await text(page.locator('p[role=status]')), 'vo_sample_1 is cancelled. The buyer was refunded and emailed.')
  })

  test('marking delivered when the payout transfer is unconfirmed shows the saved status with a payout note', async () => {
    const { page } = await open('/studio/orders')
    await page.click('[aria-label="Filter orders"] button:has-text("All")')
    const card = page.locator('article:has-text("vo_sample_3")')
    api.failNext('PATCH', '/api/seller/orders/vo_sample_3', 502, 'TRANSFER_REQUIRES_RECONCILIATION', 'The transfer needs provider reconciliation before another attempt.', true)
    await card.locator('button:has-text("delivered"), button:has-text("Delivered")').first().click(); await page.waitForTimeout(800)
    assert.match(await text(page.locator('p[role=status]')), /is now delivered\. Your payout for it still needs to be confirmed with Stripe/)
    assert.equal(await card.locator('[role=alert]').count(), 0)
  })

  test('money view: earnings by week and pending vs paid payouts, with a table of every week', async () => {
    api.setPayout('active')
    const { page, errors } = await open('/studio/payouts')
    await hydrated(page, '[data-money=total]')
    assert.equal(await text(page.locator('[data-money=total]')), '$1,360.90')   // 31 sample orders × $43.90, from the API
    assert.match(await text(page.locator('main')), /from 31 orders/)
    assert.match(await text(page.locator('[data-payout=paid]')), /Paid to your bank.*Last payout sent Dec 11, 2026.*\$878\.00/s)
    assert.match(await text(page.locator('[data-payout=sending]')), /\$43\.90/)
    assert.equal(await page.locator('[data-payout=needsReview]').count(), 0, 'no review row when nothing needs it')
    await page.getByText('Show as a table').click()
    const rows = page.locator('table[data-money=weeks] tbody tr')
    assert.equal(await rows.count(), 12)
    assert.match(await text(rows.first()), /3\s*\$138\.00\s*−\$6\.30\s*\$131\.70/)   // this week first
    assert.deepEqual(errors, [])
  })

  test('money view: a new shop under the payout hold sees the date and the held amount', async () => {
    api.reset('pending'); api.setRole('seller')
    const { page, errors } = await open('/studio/payouts')
    await hydrated(page, '[data-payout-hold]')
    assert.match(await text(page.locator('[data-payout-hold]')), /Your first payouts are on hold until Jan 4, 2027\./)
    assert.match(await text(page.locator('[data-payout=held]')), /On hold for new shops.*Sent after Jan 4, 2027.*\$43\.90/s)
    assert.deepEqual(errors, [])
  })

  test('payout setup when Stripe is unavailable explains it and changes nothing', async () => {
    api.setPayout('not_connected')
    const { page } = await open('/studio/payouts')
    await hydrated(page, 'main button')
    api.failNext('POST', '/api/seller/payouts/onboarding', 503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured.')
    await page.locator('main button:has-text("Connect"), main button:has-text("Set up"), main button:has-text("Continue")').first().click(); await page.waitForTimeout(600)
    assert.match(await text(page.locator('main [role=alert]')), /Payout setup isn’t available yet/)
    assert.match(await text(page.locator('main')), /Not connected/)
  })

  test('a suspended shop cannot change shipping settings', async () => {
    const { page } = await open('/studio/shipping')
    await hydrated(page, 'form button[type=submit]')
    api.failNext('PUT', '/api/seller/shipping', 403, 'SHOP_NOT_ACTIVE', SHOP_SUSPENDED)
    await page.locator('form button[type=submit]:visible').first().click(); await page.waitForTimeout(600)
    assert.equal(await text(page.locator('#shipping-alert [role=alert]')), SHOP_SUSPENDED)
    assert.equal(await successShown(page, 'Shipping settings saved'), 0)
  })

  test('Overview: the API decides the launch checklist; Today and Your audience show its figures', async () => {
    api.reset('pending'); api.setRole('seller')
    let { page } = await open('/studio')
    await hydrated(page, '[role=progressbar]')
    assert.match(await text(page.locator('text=/\\d of 6 done/')), /0 of 6 done/)
    for (const [label, to] of [['Set your store hours', '/studio/store-hours'], ['Claim a booth at a Bazaar Day', '/studio/bazaar-days']])
      assert.equal(new URL(await page.locator(`ol a:has-text("${label}")`).getAttribute('href'), suite.url).pathname, to)
    assert.match(await text(page.locator('ol a:has-text("Personalize your booth")')), /Still needed: tagline and About the Maker story\./)
    assert.equal(await text(page.locator('[data-today=hours]')), 'Not set yet')
    assert.match(await text(page.locator('[data-today=bazaar-day]')), /Claim a booth by/)

    api.reset('busy'); api.setRole('seller')
    ;({ page } = await open('/studio'))
    await hydrated(page, '[data-audience]')
    assert.equal(await page.locator('text=Get your booth ready').count(), 0, 'every step done: no checklist')
    assert.match(await text(page.locator('[data-today=hours]')), /^Open now · 10:00 AM – 6:00 PM ET$/)
    assert.match(await text(page.locator('[data-today=bazaar-day]')), /Your booth is booked/)
    assert.match(await text(page.locator('[data-audience=Followers]')), /12.*\+3 in 30 days/)
    assert.match(await text(page.locator('[data-audience=Returning]')), /Returning\s*1/)
  })
})
