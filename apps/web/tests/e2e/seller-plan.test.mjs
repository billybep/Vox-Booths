// MOCK-BACKED browser tests for the seller plan page (migration 0023): Starter vs Premium $19.99/month.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite

describe('seller plan (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole('seller') })

  test('shows both plans with the API price and keeps Starter', async () => {
    const { page } = await open('/studio/plan')
    await hydrated(page, "main button")
    assert.match(await text(page.locator('main')), /\$19\.99/)
    await page.getByRole('button', { name: 'Stay on Starter' }).click()
    await page.locator('[role=status]:has-text("Starter Booth")').first().waitFor()
    assert.equal(api.requests((r) => r.method === 'POST' && r.path === '/api/seller/subscription/starter').length, 1)
  })

  test('upgrade asks the API for a Stripe Checkout session', async () => {
    const { page } = await open('/studio/plan')
    await hydrated(page, "main button")
    await page.route('https://checkout.stripe.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>stripe</p>' }))
    await page.getByRole('button', { name: 'Upgrade to Premium' }).click()
    await page.waitForURL(/checkout\.stripe\.com/)
    assert.equal(api.requests((r) => r.method === 'POST' && r.path === '/api/seller/subscription/checkout').length, 1)
  })
})

describe('admin Stripe check (mock-backed)', { skip: suite.skip }, () => {
  test('shows the connected account and each check', async () => {
    api.reset('busy'); api.setRole('admin')
    const { page } = await open('/admin/stripe')
    await hydrated(page, 'h1')
    await page.locator('text=Voxlumedia (test)').first().waitFor()
    const body = await text(page.locator('main'))
    assert.match(body, /acct_fixture · Test mode/)
    assert.match(body, /Ready for test payments/)
    assert.match(body, /Stripe Tax/)
  })
})
