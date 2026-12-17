// MOCK-BACKED browser tests for chargeback protection: Marketplace Admin › Chargebacks and the seller's Payouts notice.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite

describe('chargebacks (mock-backed)', { skip: suite.skip }, () => {
  test('staff see the amount to recover and mark a lost chargeback recovered', async () => {
    api.reset('busy'); api.setRole('admin')
    const { page } = await open('/admin/disputes')
    await hydrated(page, 'h1')
    await page.getByTestId('disputes-to-recover').waitFor()
    assert.match(await text(page.getByTestId('disputes-to-recover')), /\$39\.90 to recover from sellers on 1 lost chargeback/)
    assert.equal(await page.getByTestId('dispute-card').count(), 2)
    const card = page.getByTestId('dispute-card').filter({ hasText: 'Lost, to recover' })
    await card.getByRole('button', { name: 'Write off' }).click()
    await card.getByText('Say why this amount is written off').waitFor()
    await card.getByLabel('Note').fill('Reversed in the Stripe Dashboard')
    await card.getByRole('button', { name: 'Mark recovered' }).click()
    // Wait for the saved note (the hint text also contains "recovered", so match the note itself).
    await page.getByText('Note: Reversed in the Stripe Dashboard').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Mark recovered' }).count(), 0)
  })
  test('the seller sees held payouts and the chargebacks on their orders', async () => {
    api.reset('busy'); api.setRole('seller')
    const { page } = await open('/studio/payouts')
    await hydrated(page, 'h1')
    await page.getByTestId('payouts-held').waitFor()
    const body = await text(page.locator('main'))
    assert.match(body, /Payouts are on hold/); assert.match(body, /Under review/); assert.match(body, /\$42\.00/)
    assert.doesNotMatch(body, /dp_fx/)
  })
})
