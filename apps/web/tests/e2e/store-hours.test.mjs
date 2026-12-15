// MOCK-BACKED browser tests for live store hours (migration 0017): the My Shop Dashboard editor and the homepage rows.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open } = suite
const lastBody = (method, path) => api.requests((r) => r.method === method && r.path === path).at(-1)?.body
const etDate = (plusDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + plusDays * 86400e3))
const save = async (page) => { await page.locator('form button[type=submit]:visible').first().click(); await page.waitForTimeout(700) }

describe('store hours (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => { api.reset('busy'); api.setRole('seller') })

  test('a seller adds Monday hours and saves them', async () => {
    const { page } = await open('/studio/store-hours')
    await hydrated(page, 'form button[type=submit]')
    await page.getByRole('button', { name: 'Add hours on Monday' }).click()
    await page.getByLabel('Monday closes').selectOption('16:00')
    await page.getByLabel('Time zone').selectOption('America/Chicago')
    await save(page)
    assert.deepEqual(lastBody('PUT', '/api/seller/store-hours'), { timeZone: 'America/Chicago', weekly: [{ day: 1, opens: '10:00', closes: '16:00' }], closures: [] })
    assert.ok(await page.locator('[role=status]:has-text("Store hours saved")').count() > 0)
  })

  test('a closing time before the opening time shows the API error, no success', async () => {
    const { page } = await open('/studio/store-hours')
    await hydrated(page, 'form button[type=submit]')
    await page.getByRole('button', { name: 'Add hours on Friday' }).click()
    await page.getByLabel('Friday closes').selectOption('09:00')
    await save(page)
    assert.match(await text(page.locator('form')), /Closing time must be after opening time/)
    assert.equal(await page.locator('[role=status]:has-text("Store hours saved")').count(), 0)
  })

  test('the homepage lists real store hours for today', async () => {
    api.setRole(null)
    const { page } = await open('/')
    // Fixture: the 3rd shop opens later today at 2 PM ET, so its hours show instead of "Open now".
    await page.waitForFunction(() => document.body.innerText.includes('2 PM – 6 PM ET'), null, { timeout: 15000 })
    assert.ok(await page.locator('text=Open now >> visible=true').count() > 0)
  })

  test('days off today: the dashboard says closed, with the note and the day the maker is back', async () => {
    const { page } = await open('/studio/store-hours')
    await hydrated(page, 'form button[type=submit]')
    await page.getByRole('button', { name: 'Add days off' }).click()
    await page.getByLabel('Days off 1: last day').fill(etDate(1))
    await page.getByLabel('Days off 1: note').fill('Holiday break')
    await save(page)
    assert.deepEqual(lastBody('PUT', '/api/seller/store-hours').closures, [{ start: etDate(), end: etDate(1), note: 'Holiday break' }])
    assert.ok(await page.locator('[role=status]:has-text("Store hours saved")').count() > 0)
    assert.match(await text(page.locator('[data-hours-today]')), /^Closed today \(Holiday break\) · back \w{3}, \w{3} \d{1,2}$/)
  })

  test('Your Booth says it is closed today, or names the next days off (fixture samples)', async () => {
    api.setRole(null)
    const off = (await open('/shop/lone-star-leather')).page
    await off.waitForSelector('[data-booth-hours]', { timeout: 15000 })
    assert.match(await text(off.locator('[data-booth-hours]')), /^Closed today \(Craft fair trip\) · back \w{3}, \w{3} \d{1,2}$/)
    const later = (await open('/shop/potomac-glassworks')).page
    await later.waitForSelector('[data-booth-closure]', { timeout: 15000 })
    assert.match(await text(later.locator('[data-booth-closure]')), /^Closed \w{3} \d{1,2} – (\w{3} )?\d{1,2}$/)
  })

  test('days off later on are announced on the dashboard', async () => {
    const { page } = await open('/studio/store-hours')
    await hydrated(page, 'form button[type=submit]')
    await page.getByRole('button', { name: 'Add days off' }).click()
    await page.getByLabel('Days off 1: first day').fill(etDate(10))
    await page.getByLabel('Days off 1: last day').fill(etDate(10))
    await save(page)
    assert.match(await text(page.locator('form')), /Next days off: \w{3} \d{1,2}/)
  })

  test('a last day before the first day shows the API error, no success', async () => {
    const { page } = await open('/studio/store-hours')
    await hydrated(page, 'form button[type=submit]')
    await page.getByRole('button', { name: 'Add days off' }).click()
    await page.getByLabel('Days off 1: first day').fill(etDate(5))
    await page.getByLabel('Days off 1: last day').fill(etDate(3))
    await save(page)
    assert.match(await text(page.locator('form')), /The last day must be on or after the first day/)
    assert.equal(await page.locator('[role=status]:has-text("Store hours saved")').count(), 0)
  })
})
