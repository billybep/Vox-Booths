// MOCK-BACKED: Forgot password. Off by default (the page says so and cannot send); when the API turns it on, the page sends
// the email (with the security-check token when that is on too) and shows the same neutral confirmation for any address.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const FAKE_TURNSTILE = `window.turnstile = { render(el, o) { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Verify'; b.dataset.testid = 'fake-turnstile'; b.onclick = () => o.callback('fixture-captcha-pass'); el.appendChild(b); return 'w' }, reset() {}, remove() {} }`
const sendButton = (page) => page.locator('form button[type=submit]')
const resetPosts = () => api.requests(r => r.method === 'POST' && r.path === '/api/auth/password-reset')

describe('forgot password (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset('busy'))

  test('off: the page says reset is unavailable and sends nothing', async () => {
    const { page } = await open('/forgot-password')
    await page.waitForSelector('[role=status]')
    assert.match(await text(page.locator('main [role=status]')), /cannot be requested right now/)
    assert.equal(await page.locator('button:has-text("Reset unavailable")').isDisabled(), true)
    assert.equal(await page.locator('#forgot-email').count(), 0)
    assert.equal(resetPosts().length, 0)
  })

  test('on: sends the email and shows a neutral confirmation; a bad email is a field error', async () => {
    api.setPasswordReset(true)
    const { page, errors } = await open('/forgot-password')
    await hydrated(page, 'form button[type=submit]')
    await page.fill('#forgot-email', 'not-an-email'); await sendButton(page).click()
    await until(async () => (await page.locator('#forgot-email-err').count()) > 0)
    assert.match(await text(page.locator('#forgot-email-err')), /valid email/)
    await page.fill('#forgot-email', 'someone@example.com'); await sendButton(page).click()
    await until(async () => (await page.locator('main [role=status]').count()) > 0)
    assert.match(await text(page.locator('main [role=status]')), /If an account exists for someone@example\.com, we sent a reset link/)
    assert.deepEqual(resetPosts().map(r => r.body.email), ['not-an-email', 'someone@example.com'])
    assert.deepEqual(errors, [])
  })

  test('on with the security check: waits for it and sends the token', async () => {
    api.setPasswordReset(true); api.setCaptcha('0x4AAAAAAAfixture')
    const { page } = await open(null)
    await page.route('https://challenges.cloudflare.com/**', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_TURNSTILE }))
    await page.goto(suite.url + '/forgot-password', { waitUntil: 'networkidle' })
    await hydrated(page, 'form button[type=submit]')
    await page.waitForSelector('[data-testid=fake-turnstile]')
    await page.fill('#forgot-email', 'someone@example.com')
    assert.equal(await sendButton(page).isDisabled(), true)
    await page.click('[data-testid=fake-turnstile]'); await sendButton(page).click()
    await until(async () => (await page.locator('main [role=status]').count()) > 0)
    assert.equal(resetPosts()[0].body.captchaToken, 'fixture-captcha-pass')
  })

  test('My Shop Dashboard › Account links to Forgot password', async () => {
    api.setRole('seller')
    const { page } = await open('/studio/settings')
    await page.waitForSelector('a:has-text("Change password")')
    assert.equal(await page.getAttribute('a:has-text("Change password")', 'href'), '/forgot-password')
  })
})
