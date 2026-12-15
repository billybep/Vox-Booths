// MOCK-BACKED browser tests for Shippo tracking: the buyer's "Track package" line on the order page
// (apps/api/src/routes/orders.ts loadOrder `shipment`) and Marketplace Admin › Shipments (routes/admin-shipments.ts).
// Data: tests/support/fixture-api/shipping.mjs. No Shippo or carrier service is contacted.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite

const row = (id, status, extra = {}) => ({ id, vendorOrderId: `VB-FX${id}-1`, orderId: `VB-FX${id}`, shop: { id: 'shp_fx', name: 'Blue Ridge Clayworks' }, status, statusSource: 'webhook', carrierStatus: null,
  carrier: 'USPS', service: 'Ground Advantage', trackingNumber: `9400FX${id}`, trackingUrl: null, labelCostCents: 545, purchasedAt: '2026-12-10T12:00:00.000Z', updatedAt: '2026-12-11T12:00:00.000Z', lastCheckedAt: null, ...extra })

describe('shipment tracking (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset() })

  test('the buyer sees the label status and a Track package link to the carrier', async () => {
    api.setShipping({ buyerShipments: { 'VB-FXG001-1': { carrier: 'USPS', service: 'Ground Advantage', trackingNumber: '9400111899223344556677', trackingUrl: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223344556677', status: 'in_transit', estimatedDelivery: null } } })
    const { page, errors } = await open('/orders/VB-FXG001?key=fixture-guest-key')
    await hydrated(page, '[data-testid="shipment-line"]')
    const line = page.getByTestId('shipment-line')
    assert.match(await text(line), /In transit · USPS Ground Advantage · 9400111899223344556677/)
    const link = line.getByRole('link', { name: /Track package/ })
    assert.equal(await link.getAttribute('href'), 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223344556677')
    assert.equal(await link.getAttribute('target'), '_blank')
    assert.match(await link.getAttribute('rel'), /noopener/)
    assert.deepEqual(errors, [])
  })

  test('an order without a label shows no tracking line', async () => {
    const { page } = await open('/orders/VB-FXG001?key=fixture-guest-key')
    await hydrated(page, '.vb-commerce-card')
    assert.equal(await page.getByTestId('shipment-line').count(), 0)
  })

  test('admin Shipments lists labels, filters by status and shows the webhook backlog', async () => {
    api.setShipping({ adminShipments: { inbox: { pending: 1, failed: 2, gaveUp: 0 }, shipments: [row('A1', 'in_transit', { trackingUrl: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400FXA1', carrierStatus: 'TRANSIT' }), row('B2', 'failure')] } })
    api.setRole('admin')
    const { page, errors } = await open('/admin/shipments')
    await hydrated(page, 'h1')
    await until(async () => /Carrier updates waiting: 1 new, 2 retrying/.test(await text(page.locator('body'))))
    await until(async () => /2 shipments/.test(await text(page.locator('body'))))
    await page.getByRole('group', { name: 'Filter shipments' }).getByRole('button', { name: 'Delivery problem' }).click()
    await until(async () => /1 shipment\b/.test(await text(page.locator('body'))))
    assert.match(await text(page.locator('body')), /VB-FXB2/)
    assert.doesNotMatch(await text(page.locator('body')), /VB-FXA1/)
    assert.deepEqual(errors, [])
  })

  test('before the shipping database update the page says labels are not switched on', async () => {
    api.setRole('support')
    const { page } = await open('/admin/shipments')
    await hydrated(page, 'h1')
    await until(async () => /Shipping labels are not switched on yet/.test(await text(page.locator('body'))))
  })

  test('a moderator without orders:read does not get the page', async () => {
    api.setRole('moderator')
    const { page } = await open('/admin/shipments')
    await hydrated(page, 'h1')
    await until(async () => /Shipments isn’t part of your role/.test(await text(page.locator('body'))))
  })
})
