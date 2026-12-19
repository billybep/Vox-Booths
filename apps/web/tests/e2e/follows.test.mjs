// MOCK-BACKED browser tests for following a maker and Bazaar Day reminders (migration 0018): the shop page button, the
// Bazaar Day "Remind me" button, and the account Following page. Data: tests/support/fixture-api/follows.mjs.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const calls = (method, path) => api.requests((r) => r.method === method && r.path === path).length

/** Next month's first Saturday: always an upcoming, published Bazaar Day in the fixture. */
function upcomingSlug(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric' }).formatToParts(now).map((p) => [p.type, Number(p.value)]))
  const y = parts.month === 12 ? parts.year + 1 : parts.year, m = parts.month === 12 ? 1 : parts.month + 1
  let d = 1
  while (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 6) d++
  return `bazaar-day-${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

describe('follows and reminders (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole(null) })

  test('a signed-out visitor who taps Follow is sent to sign in and back', async () => {
    const { page } = await open('/shop/blue-ridge-clayworks')
    await hydrated(page, 'main h1')
    await page.getByRole('button', { name: /^Follow/ }).click()
    await until(() => page.url().includes('/login?next=%2Fshop%2Fblue-ridge-clayworks'))
    assert.equal(calls('PUT', '/api/shops/blue-ridge-clayworks/follow'), 0)
  })

  test('a buyer follows a maker, sees them under Following, and unfollows', async () => {
    api.setRole('buyer')
    const { page, errors } = await open('/shop/blue-ridge-clayworks')
    await hydrated(page, 'main h1')
    const button = page.getByRole('button', { name: /^Follow/ })
    await button.click()
    await page.getByRole('button', { name: /^Following/ }).waitFor()
    assert.equal(await page.getByRole('button', { name: /^Following/ }).getAttribute('aria-pressed'), 'true')
    assert.match(await text(page.locator('main')), /1 follower(?!s)/)
    assert.match(await text(page.locator('main')), /You follow Blue Ridge Clayworks/)
    assert.equal(calls('PUT', '/api/shops/blue-ridge-clayworks/follow'), 1)

    const account = await open('/account/following')
    await hydrated(account.page, 'main h1')
    await account.page.getByRole('link', { name: /Blue Ridge Clayworks/ }).waitFor()
    await account.page.getByRole('button', { name: 'Unfollow Blue Ridge Clayworks' }).click()
    await account.page.getByText('You don’t follow any makers yet').waitFor()
    assert.equal(calls('DELETE', '/api/shops/blue-ridge-clayworks/follow'), 1)
    assert.deepEqual(errors, [])
  })

  test('a buyer asks to be reminded about a Bazaar Day and cancels it from the account page', async () => {
    api.setRole('buyer')
    const slug = upcomingSlug()
    const { page, errors } = await open('/bazaar-days/' + slug)
    await hydrated(page, 'main h1')
    assert.equal(await page.getByRole('link', { name: /Add to calendar/ }).getAttribute('href'), `/api/bazaar-days/${slug}/calendar.ics`)
    await page.getByRole('button', { name: 'Remind me' }).click()
    await page.getByRole('button', { name: 'Reminder set' }).waitFor()
    assert.match(await text(page.locator('main')), /We’ll email buyer\.a@example\.com the day before and 15 minutes before it starts/)

    const account = await open('/account/following')
    await hydrated(account.page, 'main h1')
    await account.page.getByRole('button', { name: 'Cancel reminder' }).click()
    await account.page.getByText('No reminders yet.').waitFor()
    assert.equal(api.requests((r) => r.method === 'DELETE' && /^\/api\/bazaar-days\/[^/]+\/reminder$/.test(r.path)).length, 1)
    assert.deepEqual(errors, [])
  })

  test('Your Booth lists the Bazaar Days where the maker has a booth, with Remind me', async () => {
    api.setRole('buyer')
    const { page, errors } = await open('/shop/green-mountain-woodshop')
    const section = page.locator('#bazaar-days')
    await hydrated(page, '#bazaar-days button')
    assert.equal(await page.locator('nav[aria-label="Booth sections"] a[href="#bazaar-days"]').count(), 1)
    const cards = section.locator('[data-booth-day]')
    assert.equal(await cards.count(), 2)
    for (let i = 0; i < 2; i++) assert.match(await cards.nth(i).locator('a').getAttribute('href'), /^\/bazaar-days\/bazaar-day-\d{4}-\d{2}-\d{2}$/)
    await section.getByRole('button', { name: 'Remind me' }).first().click()
    await section.getByRole('button', { name: 'Reminder set' }).first().waitFor()
    assert.match(await text(section), /We’ll email buyer\.a@example\.com the day before/)
    assert.equal(api.requests((r) => r.method === 'PUT' && /^\/api\/bazaar-days\/[^/]+\/reminder$/.test(r.path)).length, 1)

    const none = (await open('/shop/lone-star-leather')).page
    await hydrated(none, 'main h1')
    assert.equal(await none.locator('#bazaar-days').count(), 0, 'no booth at a Bazaar Day: no section')
    assert.deepEqual(errors, [])
  })

  test('the homepage hero Remind me works for the next Bazaar Day', async () => {
    api.setRole('buyer')
    const { page } = await open('/')
    await hydrated(page, 'section[aria-labelledby="hero-title"] button')
    // The fixture's Bazaar Days are real Saturdays, 10 AM to 4 PM Eastern, so the hero's day can be live when this runs.
    if (/Happening now/.test(await page.locator('section[aria-labelledby="hero-title"]').innerText())) {
      // A Saturday during market hours: the next Bazaar Day is already live, so there is nothing to be reminded of.
      await page.waitForTimeout(300)
      assert.equal(await page.locator('section[aria-labelledby="hero-title"]').getByRole('button', { name: 'Remind me' }).count(), 0)
      return
    }
    await page.locator('section[aria-labelledby="hero-title"]').getByRole('button', { name: 'Remind me' }).click()
    await page.locator('section[aria-labelledby="hero-title"]').getByRole('button', { name: 'Reminder set' }).waitFor()
    assert.ok(api.requests((r) => r.method === 'PUT' && /^\/api\/bazaar-days\/[^/]+\/reminder$/.test(r.path)).length === 1)
  })
})
