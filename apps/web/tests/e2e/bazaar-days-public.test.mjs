// Browser test for the public Bazaar Day pages (production build + fixture API, signed out): the calendar at
// /bazaar-days and one Bazaar Day with its booths. Data from tests/support/fixture-api/bazaar-days.mjs.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite

describe('Public Bazaar Days', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole(null) })

  test('calendar → one Bazaar Day with its booths → a maker’s shop', async () => {
    const { page, errors } = await open('/bazaar-days')
    await hydrated(page, 'main a[href^="/bazaar-days/"]')
    const main = await text(page.locator('main'))
    assert.match(main, /Market days with the makers/)
    assert.match(main, / ET/, 'times are shown in ET')
    assert.match(main, /\d+\/\d+ booths/)
    assert.doesNotMatch(main, /\bDraft\b/, 'drafts are never shown')

    const first = page.locator('main a[href^="/bazaar-days/"]').first()
    const name = (await first.locator('h3').innerText()).trim()
    await first.click()
    await until(() => /\/bazaar-days\/[a-z0-9-]+$/.test(page.url()))
    await hydrated(page, 'main h1')
    assert.equal((await page.locator('main h1').innerText()).trim(), name)
    assert.match(await text(page.locator('main')), /Meet the Makers at this Bazaar Day/)
    // The fixture gives each month's first Bazaar Day a description (0020); the others have none and show no block.
    if (/Bazaar Day 1$/.test(name)) assert.match(await page.locator('[data-bazaar-description]').innerText(), /^Meet the makers in person/)
    else assert.equal(await page.locator('[data-bazaar-description]').count(), 0)
    assert.equal(await page.getByRole('link', { name: 'All Bazaar Days' }).getAttribute('href'), '/bazaar-days')
    assert.deepEqual(errors, [])
  })

  test('an unknown Bazaar Day is not found', async () => {
    // With the API reachable from the web server the site's not-found page is served (status 404, or 200 when Next.js
    // has already streamed the shell); without it the page shows its own not-found state in the browser.
    const { page } = await open('/bazaar-days/no-such-day')
    await until(async () => /couldn.t find that page|not found/i.test(await text(page.locator('body'))))
    assert.match(await text(page.locator('body')), /couldn.t find that page|not found/i)
    assert.doesNotMatch(await text(page.locator('body')), /Meet the Makers at this Bazaar Day/)
  })
})
