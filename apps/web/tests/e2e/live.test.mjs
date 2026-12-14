// MOCK-BACKED browser tests for live booths, the doorbell and notifications (migration 0021): the booth page, the
// homepage "Live at their booths" row, My Shop Dashboard › Live booth and the Following page's alerts switch.
// Data: tests/support/fixture-api/live.mjs. No LiveKit server or push service is contacted: the tests stop before
// "Watch live" or "Go live" would open a real connection.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const calls = (method, path) => api.requests((r) => r.method === method && r.path === path).length
const SHOP = '/shop/blue-ridge-clayworks'

describe('live booths and doorbell (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole(null) })

  test('with live booths off, the booth shows no live badge and no doorbell', async () => {
    const { page, errors } = await open(SHOP)
    await hydrated(page, 'main h1')
    await page.waitForTimeout(400)
    assert.equal(await page.locator('[data-doorbell]').count(), 0)
    assert.equal(await page.locator('[data-live-badge]').count(), 0)
    assert.equal(await page.locator('[data-live-viewer]').count(), 0)
    assert.deepEqual(errors, [])
  })

  test('a signed-out visitor who rings the doorbell is sent to sign in first', async () => {
    api.setLive({ enabled: true })
    const { page } = await open(SHOP)
    await hydrated(page, '[data-doorbell]')
    await page.click('[data-doorbell]')
    await until(() => page.url().includes('/login?next=%2Fshop%2Fblue-ridge-clayworks'))
    assert.equal(calls('POST', '/api/shops/blue-ridge-clayworks/doorbell'), 0)
  })

  test('a buyer rings once; the maker sees the ring in My Shop Dashboard', async () => {
    api.setLive({ enabled: true, push: true }); api.setRole('buyer')
    const { page } = await open(SHOP)
    await hydrated(page, '[data-doorbell]')
    await page.click('[data-doorbell]')
    await until(async () => /got your ring/.test(await text(page.locator('main'))))
    assert.equal(await page.locator('[data-doorbell]').isDisabled(), true)
    assert.match(await text(page.locator('[data-doorbell]')), /Doorbell rung/)
    assert.equal(calls('POST', '/api/shops/blue-ridge-clayworks/doorbell'), 1)

    api.setRole('seller')
    const studio = await open('/studio/live')
    await hydrated(studio.page, '[data-rings]')
    assert.match(await text(studio.page.locator('[data-rings]')), /Avery/)
    assert.doesNotMatch(await text(studio.page.locator('[data-rings]')), /Avery Buyer/, 'first name only')
    assert.equal(await studio.page.locator('[data-rings] li').count(), 1)
  })

  test('a live booth shows the badge and the Watch live player instead of the doorbell', async () => {
    api.setLive({ enabled: true, live: { 'blue-ridge-clayworks': 'Glazing a new batch of mugs' } })
    const { page, errors } = await open(SHOP)
    await hydrated(page, '[data-live-viewer]')
    assert.equal(await page.locator('[data-live-badge]').first().isVisible(), true)
    assert.match(await text(page.locator('[data-live-viewer]')), /Glazing a new batch of mugs/)
    assert.equal(await page.getByRole('button', { name: 'Watch live' }).isVisible(), true)
    assert.equal(await page.locator('[data-doorbell]').count(), 0)
    assert.deepEqual(errors, [])
  })

  test('the homepage lists booths that are live, linking to the player', async () => {
    const home = await open('/')
    await hydrated(home.page, 'main h1')
    await home.page.waitForTimeout(500)
    assert.equal(await home.page.locator('[data-live-now]').count(), 0, 'hidden when nobody is live')
    api.setLive({ enabled: true, live: { 'blue-ridge-clayworks': 'Throwing bowls' } })
    const { page } = await open('/')
    await hydrated(page, '[data-live-now]')
    assert.match(await text(page.locator('[data-live-now]')), /Live at their booths.*Throwing bowls/s)
    assert.equal(await page.locator('[data-live-now] a').first().getAttribute('href'), '/shop/blue-ridge-clayworks#live')
  })

  test('My Shop Dashboard › Live booth: coming soon while off; Go live and the title field when on', async () => {
    api.setRole('seller')
    const off = await open('/studio/live')
    await hydrated(off.page, '[data-live-off]')
    assert.match(await text(off.page.locator('[data-live-off]')), /coming soon/)
    assert.equal(await off.page.getByRole('link', { name: 'Live booth' }).first().getAttribute('href'), '/studio/live')

    api.setLive({ enabled: true })
    const { page, errors } = await open('/studio/live')
    await hydrated(page, 'form button[type=submit]')
    assert.match(await text(page.locator('form button[type=submit]')), /Go live/)
    assert.equal(await page.getByLabel('What are you doing?').getAttribute('maxlength'), '120')
    assert.match(await text(page.locator('main')), /No rings yet/)
    assert.deepEqual(errors, [])
  })

  test('Following › Live now alerts explains when notifications are not available', async () => {
    api.setRole('buyer')
    const { page } = await open('/account/following')
    await hydrated(page, '[data-notifications]')
    await until(async () => (await page.locator('[data-notifications]').getAttribute('data-notifications')) !== 'loading')
    const state = await page.locator('[data-notifications]').getAttribute('data-notifications')
    assert.ok(['unavailable', 'unsupported'].includes(state), state)
    assert.match(await text(page.locator('[data-notifications]')), /coming soon|can’t show notifications/)
  })

  test('with push on, the switch offers to turn notifications on', async () => {
    api.setLive({ push: true }); api.setRole('buyer')
    const { page } = await open('/account/following')
    await hydrated(page, '[data-notifications]')
    await until(async () => (await page.locator('[data-notifications]').getAttribute('data-notifications')) !== 'loading')
    const state = await page.locator('[data-notifications]').getAttribute('data-notifications')
    // Headless Chromium supports the Push API; it reports "off" until the member turns it on.
    if (state === 'off') assert.equal(await page.getByRole('button', { name: 'Turn on notifications' }).isVisible(), true)
    else assert.ok(['unsupported', 'denied'].includes(state), state)
  })
})
