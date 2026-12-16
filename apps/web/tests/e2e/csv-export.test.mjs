// MOCK-BACKED browser tests for the order CSV downloads on My Shop Dashboard and Marketplace Admin.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { hydrated, setupBrowserSuite } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite

async function grab(page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()])
  return { name: dl.suggestedFilename(), body: await readFile(await dl.path(), 'utf8') }
}

describe('order CSV export (mock-backed)', { skip: suite.skip }, () => {
  test('the seller downloads the orders shown', async () => {
    api.reset('busy'); api.setRole('seller')
    const { page } = await open('/studio/orders')
    await hydrated(page, 'h1')
    await page.getByRole('button', { name: /^All/ }).click()
    const { name, body } = await grab(page)
    assert.match(name, /^orders-\d{4}-\d{2}-\d{2}\.csv$/)
    assert.match(body, /^﻿Order,Date,Status,Delivery,Buyer/)
    assert(body.trim().split('\r\n').length > 1)
  })
  test('staff download one row per shop order', async () => {
    api.reset('busy'); api.setRole('admin')
    const { page } = await open('/admin/orders')
    await hydrated(page, 'h1')
    const { name, body } = await grab(page)
    assert.match(name, /^marketplace-orders-/)
    assert.match(body, /Shop order,Shop,Shop status/)
    assert(body.trim().split('\r\n').length > 1)
  })
})
