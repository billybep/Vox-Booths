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
  test('lists payout setups that stopped, with Stripe\'s own message and a link to the request', async () => {
    api.reset('busy'); api.setRole('admin')
    const { page, errors } = await open('/admin/stripe')
    await page.locator('[data-testid=connect-review]').first().waitFor()
    const cards = page.locator('[data-testid=connect-review]')
    assert.equal(await cards.count(), 2)
    const first = await text(cards.nth(0))
    assert.match(first, /Vain Luxuries/)
    assert.match(first, /Stripe refused the request\. \(HTTP 400\)/)
    assert.match(await text(cards.nth(0).locator('[data-testid=stripe-message]')), /Stripe said: Stripe no longer recommends Accounts v1/)
    const link = cards.nth(0).getByRole('link', { name: /Open in Stripe logs/ })
    assert.equal(await link.getAttribute('href'), 'https://dashboard.stripe.com/test/logs/req_6kaZm6zEJ3w31E')
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.equal(await cards.nth(1).locator('[data-testid=stripe-message]').count(), 0)
    assert.match(await text(cards.nth(1)), /No answer from Stripe yet/)
    assert.equal(await cards.nth(1).getByRole('button', { name: /Clear failed setup/ }).count(), 0)
    assert.deepEqual(errors, [])
  })
  test('clears a payout setup that Stripe refused, after a confirmation, and the list updates', async () => {
    api.reset('busy'); api.setRole('admin')
    const { page, errors } = await open('/admin/stripe')
    await page.locator('[data-testid=connect-review]').first().waitFor()
    await page.getByRole('button', { name: 'Clear failed setup for Vain Luxuries' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Clear this payout setup?' })
    await dialog.waitFor()
    assert.match(await text(dialog), /Stripe refused the request for Vain Luxuries \(HTTP 400\), so no Stripe account was created/)
    await dialog.getByLabel('Reason (optional)').fill('Switched to Accounts v2')
    await dialog.getByRole('button', { name: 'Clear setup' }).click()
    await page.getByRole('status').filter({ hasText: 'Payout setup cleared for Vain Luxuries' }).waitFor()
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=connect-review]').length === 1)
    assert.match(await text(page.locator('[data-testid=connect-review]').first()), /Marsh & Kiln/)
    assert.equal(await dialog.count(), 0)
    assert.deepEqual(errors, [])
  })
})
