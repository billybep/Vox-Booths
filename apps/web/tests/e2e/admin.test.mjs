// MOCK-BACKED browser tests for Marketplace Admin (production build of apps/web + in-memory fixture API).
// They check what each staff role is offered in the UI. Frontend checks never replace the API's own authorization:
// the same rules must also be verified against the real backend (tests/integration).
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'
import { requestProblems } from '../support/contract.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const asRole = async (role, path) => { api.setRole(role); return open(path) }
const sidebar = async (page) => (await page.locator('aside nav a').allTextContents()).map((s) => s.trim()).filter(Boolean)
const lastBody = (method, path) => api.requests((r) => r.method === method && r.path === path).at(-1)?.body

// From the shared permission matrix (packages/shared PERMISSIONS) and the sidebar's per-item permissions.
const SECTIONS = {
  admin: ['Overview', 'Sellers & verification', 'Listings', 'Reports & reviews', 'Categories', 'Site images', 'Orders & refunds', 'Shipments', 'Chargebacks', 'Finance', 'Users & staff', 'Settings', 'Audit log', 'Bazaar Days'],
  moderator: ['Overview', 'Sellers & verification', 'Listings', 'Reports & reviews'],
  support: ['Overview', 'Sellers & verification', 'Orders & refunds', 'Shipments', 'Chargebacks', 'Users & staff'],
}

describe('marketplace admin (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset('busy'))

  test('each staff role sees only its sections in the sidebar', async () => {
    for (const [role, expected] of Object.entries(SECTIONS)) {
      const { page } = await asRole(role, '/admin')
      assert.deepEqual((await sidebar(page)).sort(), [...expected].sort(), role)
    }
  })

  test('pages outside a role explain it and call none of that page’s endpoints', async () => {
    const cases = [['moderator', '/admin/orders', '/api/admin/orders'], ['moderator', '/admin/settings', '/api/admin/settings'], ['moderator', '/admin/audit', '/api/admin/audit'],
      ['support', '/admin/reports', '/api/admin/reports'], ['support', '/admin/settings', '/api/admin/settings'], ['support', '/admin/audit', '/api/admin/audit']]
    for (const [role, path, endpoint] of cases) {
      api.clearRequests()
      const { page } = await asRole(role, path)
      assert.match(await text(page.locator('main h1')), /isn’t part of your role/, `${role} ${path}`)
      assert.equal(api.requests((r) => r.path === endpoint).length, 0, `${role} must not call ${endpoint}`)
    }
  })

  test('seller verification: support is read-only; a rejection needs a reason the seller will see', async () => {
    const support = await asRole('support', '/admin/sellers')
    // Row buttons only: filter chips such as 'Awaiting review' would also match a text search.
    await hydrated(support.page, 'main table button'); await support.page.locator('main table tbody button').first().click(); await support.page.waitForSelector('[role=dialog]')
    assert.equal(await support.page.locator('[role=dialog] button:has-text("Approve"), [role=dialog] button:has-text("Reject"), [role=dialog] button:has-text("Suspend")').count(), 0)

    const { page } = await asRole('admin', '/admin/sellers')
    await page.locator('button:has-text("Review"):has-text("Green Mountain Woodshop")').first().click(); await page.waitForSelector('[role=dialog]')
    await page.click('[role=dialog] button:has-text("Reject")'); await page.waitForSelector('[role=alertdialog]')
    await page.click('[role=alertdialog] button.vbx-btn'); await page.waitForSelector('#action-reason-err')
    assert.match(await text(page.locator('#action-reason-err')), /reason/i)
    await page.fill('#action-reason', 'Photos do not show handmade work'); await page.click('[role=alertdialog] button.vbx-btn')
    await page.waitForSelector('[role=dialog]', { state: 'detached' })
    assert.match(await text(page.locator('main p[role=status]')), /Green Mountain Woodshop/)
    assert.deepEqual(lastBody('PATCH', '/api/admin/sellers/shp_greenmtn'), { status: 'rejected', reason: 'Photos do not show handmade work' })
  })

  test('sellers: an incomplete booth profile (tagline, About) is flagged but approval is not blocked', async () => {
    const { page } = await asRole('admin', '/admin/sellers')
    await page.locator('button:has-text("Review"):has-text("Loom & Thread")').first().click(); await page.waitForSelector('[role=dialog]')
    assert.match(await text(page.locator('[data-booth-profile=incomplete]')), /Still needed: tagline and About the Maker story\./)
    await page.click('[role=dialog] button.vbx-btn:has-text("Approve")'); await page.waitForSelector('[role=alertdialog]')
    assert.match(await text(page.locator('[role=alertdialog]')), /booth profile still needs: tagline and About the Maker story/)
    await page.click('[role=alertdialog] button.vbx-btn'); await page.waitForSelector('[role=dialog]', { state: 'detached' })
    assert.equal(lastBody('PATCH', '/api/admin/sellers/shp_loom').status, 'approved')
  })

  test('sellers: a shop without a city and state cannot be approved yet', async () => {
    api.clearLocation('shp_loom')
    const { page } = await asRole('admin', '/admin/sellers')
    await page.locator('button:has-text("Review"):has-text("Loom & Thread")').first().click(); await page.waitForSelector('[role=dialog]')
    await page.click('[role=dialog] button.vbx-btn:has-text("Approve")'); await page.waitForSelector('[role=alertdialog]')
    assert.match(await text(page.locator('[data-location-required]')), /needs the shop’s city and state/)
    assert.equal(await page.locator('[role=alertdialog] button.vbx-btn').isDisabled(), true)
    assert.match(await text(page.locator('[role=alertdialog]')), /booth profile still needs: tagline, About the Maker story and city and state/)
  })

  test('refunds: input is checked, provider outcomes are explained, and the request follows the contract', async () => {
    const { page } = await asRole('admin', '/admin/orders')
    await page.locator('button:has-text("View"):has-text("ord_sample_5")').click(); await page.waitForSelector('[role=dialog]')
    const openRefund = async () => { await page.locator('[role=dialog] li:has-text("Loom & Thread") button:has-text("Refund")').click(); await page.waitForSelector('[role=alertdialog]') }
    const confirm = async () => { await page.click('[role=alertdialog] button.vbx-btn'); await page.waitForTimeout(500) }
    const dialogAlert = () => text(page.locator('[role=alertdialog] [role=alert]'))
    await openRefund(); await confirm()
    assert.match(await dialogAlert(), /reason/i, 'reason required before any request')
    await page.selectOption('[role=alertdialog] select', 'Goodwill'); await page.fill('[role=alertdialog] input[inputmode=decimal]', '500'); await confirm()
    assert.match(await dialogAlert(), /Refund must be between \$0\.01 and \$46\.93/, 'API amount limit shown')
    api.failNext('POST', '/api/admin/orders/ord_sample_5/refunds', 502, 'REFUND_REQUIRES_RECONCILIATION', 'The refund outcome must be reconciled before another attempt.')
    api.clearRequests(); await page.fill('[role=alertdialog] input[inputmode=decimal]', '10'); await confirm()
    assert.match(await dialogAlert(), /Stripe didn’t confirm this refund, so nothing was recorded/)
    assert.ok(await until(() => api.requests((r) => r.method === 'GET' && r.path === '/api/admin/orders').length > 0), 'orders reloaded to show the flag')
    await confirm()
    assert.deepEqual(requestProblems('adminRefund', lastBody('POST', '/api/admin/orders/ord_sample_5/refunds')), [])
    assert.match(await text(page.locator('[role=dialog] p[role=status]')), /Refunded \$10\.00 on vo_sample_5b/)
  })

  test('support can open orders and refund; moderators are not offered orders at all', async () => {
    const { page } = await asRole('support', '/admin/orders')
    await page.locator('button:has-text("View")').first().click(); await page.waitForSelector('[role=dialog]')
    assert.ok(await page.locator('[role=dialog] button:has-text("Refund")').count() > 0)
    const mod = await asRole('moderator', '/admin')
    assert.ok(!(await sidebar(mod.page)).includes('Orders & refunds'))
  })

  test('reports: a moderator resolves a report with a staff note', async () => {
    const { page } = await asRole('moderator', '/admin/reports')
    await hydrated(page, 'main button')
    await page.locator('main ul li button:has-text("Review")').first().click(); await page.waitForSelector('[role=dialog]') // a report row, not the Reviews tab
    await page.click('[role=dialog] button:has-text("Mark resolved")'); await page.waitForSelector('[role=alertdialog]')
    await page.fill('#report-note', 'Checked the listing photos'); await page.click('[role=alertdialog] button.vbx-btn')
    await page.waitForSelector('[role=dialog]', { state: 'detached' })
    assert.match(await text(page.locator('main p[role=status]')), /marked resolved/)
    const patch = api.requests((r) => r.method === 'PATCH' && r.path.startsWith('/api/admin/reports/')).at(-1)
    assert.deepEqual(requestProblems('reportResolve', patch.body), []); assert.deepEqual(patch.body, { status: 'resolved', note: 'Checked the listing photos' })
    assert.match((await page.locator('[aria-label="Filter reports by status"] button').allTextContents()).join(' '), /Open\s*2/)
  })

  test('audit log: filters narrow the list and an entry opens its details (read-only)', async () => {
    const { page } = await asRole('admin', '/admin/audit')
    const total = await text(page.locator('main p[aria-live=polite]'))
    await page.selectOption('select[aria-label="Filter by activity type"]', 'money')
    assert.notEqual(await text(page.locator('main p[aria-live=polite]')), total)
    await page.locator('main table tbody tr:has(td) button, main ul li button').first().click(); await page.waitForSelector('[role=dialog]')
    assert.match(await text(page.locator('[role=dialog] dl')), /What happened/)
    assert.equal(api.requests((r) => r.path.startsWith('/api/admin/audit') && r.method !== 'GET').length, 0, 'never written to')
  })

  test('settings: format errors stay local, and a save sends only what changed', async () => {
    const { page } = await asRole('admin', '/admin/settings')
    await hydrated(page, 'form button[type=submit]')
    const fee = page.getByLabel('Platform fee')
    api.clearRequests(); await fee.fill('abc'); await page.click('button[type=submit]'); await page.waitForTimeout(300)
    assert.match(await text(page.locator('form [role=alert]')), /Enter a percentage/)
    assert.equal(api.requests((r) => r.method === 'PUT').length, 0)
    await fee.fill('4.5'); await page.click('button[type=submit]'); await page.waitForTimeout(600)
    const body = lastBody('PUT', '/api/admin/settings')
    assert.deepEqual(body, { platformFeeRate: 0.045 }); assert.deepEqual(requestProblems('settingsSave', body), [])
    assert.match(await text(page.locator('main p[role=status]')), /Settings saved/)
  })

  test('settings: the new-seller payout hold switch is checked locally and saved as { enabled, days }', async () => {
    const { page } = await asRole('admin', '/admin/settings')
    await hydrated(page, 'form button[type=submit]')
    assert.equal(await page.getByLabel('Hold payouts for new sellers').isChecked(), false, 'off by default')
    await page.getByLabel('Hold payouts for new sellers').check()
    const days = page.getByLabel('Hold length (days)')
    api.clearRequests(); await days.fill('90'); await page.click('button[type=submit]'); await page.waitForTimeout(300)
    assert.match(await text(page.locator('form')), /whole number of days from 1 to 60/)
    assert.equal(await days.getAttribute('aria-invalid'), 'true')
    assert.equal(api.requests((r) => r.method === 'PUT').length, 0)
    await days.fill('21'); await page.click('button[type=submit]'); await page.waitForTimeout(600)
    const body = lastBody('PUT', '/api/admin/settings')
    assert.deepEqual(body, { payoutHold: { enabled: true, days: 21 } }); assert.deepEqual(requestProblems('settingsSave', body), [])
    await page.reload(); await hydrated(page, 'form button[type=submit]')
    assert.equal(await page.getByLabel('Hold payouts for new sellers').isChecked(), true)
    assert.equal(await page.getByLabel('Hold length (days)').inputValue(), '21')
  })

  test('settings: a scheduled featured slot is checked locally and saved with ISO times', async () => {
    const { page } = await asRole('admin', '/admin/settings')
    await hydrated(page, 'form button[type=submit]')
    assert.match(await text(page.getByRole('region', { name: 'Scheduled features' }).or(page.locator('section:has-text("Scheduled features")')).first()), /Nothing scheduled/)
    const shop = page.getByLabel('Shop', { exact: true })
    await page.waitForFunction(() => document.querySelectorAll('select option').length > 3)
    api.clearRequests()
    await page.getByRole('button', { name: 'Add to schedule' }).click()
    assert.match(await text(page.locator('form')), /Choose a shop/)
    const value = await shop.locator('option').nth(1).getAttribute('value')
    await shop.selectOption(value)
    // Dates relative to today, so the slot is always upcoming (a fixed date turns into "running" once it passes).
    const day = (n) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T09:00` }
    await page.getByLabel('Starts').fill(day(10)); await page.getByLabel('Ends').fill(day(9))
    await page.getByRole('button', { name: 'Add to schedule' }).click()
    assert.match(await text(page.locator('form')), /The end must be after the start/)
    await page.getByLabel('Ends').fill(day(17))
    await page.getByRole('button', { name: 'Add to schedule' }).click()
    assert.equal(await page.locator('[data-featured-schedule] li').count(), 1)
    assert.equal(api.requests((r) => r.method === 'PUT').length, 0, 'nothing saved until Save')
    await page.click('button[type=submit]'); await page.waitForTimeout(600)
    const body = lastBody('PUT', '/api/admin/settings')
    assert.deepEqual(Object.keys(body), ['featuredSchedule']); assert.deepEqual(requestProblems('settingsSave', body), [])
    const [slot] = body.featuredSchedule
    assert.equal(slot.kind, 'shop'); assert.equal(slot.targetId, value)
    assert.match(slot.startsAt, /^\d{4}-\d\d-\d\dT\d\d:00:00\.000Z$/)
    assert.equal(Date.parse(slot.endsAt) - Date.parse(slot.startsAt), 7 * 86_400_000)
    await page.reload(); await hydrated(page, '[data-featured-schedule]')
    assert.equal(await page.locator('[data-featured-schedule] li[data-slot-state=upcoming]').count(), 1)
  })
})
