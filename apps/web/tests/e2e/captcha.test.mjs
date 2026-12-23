// MOCK-BACKED: the sign-in security check (Cloudflare Turnstile). The real widget script is replaced by a local stand-in, so
// no request leaves the machine. Checks that the pages stay as before when the API has the check off, and that with it on the
// buttons wait for a passing token, the token is sent, and a fresh one is needed after a failed attempt (tokens are single use).
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'
import { FIXTURE_PASSWORD } from '../support/fixture-api/server.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite

// Renders a "Verify" button; each click hands the page a token, as the real widget does once a visitor passes.
const FAKE_TURNSTILE = `window.__captchaRenders = 0; window.__captchaResets = 0;
window.turnstile = {
  render(el, opts) { window.__captchaRenders++; window.__captchaKey = opts.sitekey
    const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Verify'; b.dataset.testid = 'fake-turnstile'
    b.onclick = () => opts.callback('fixture-captcha-pass'); el.appendChild(b); return 'w1' },
  reset() { window.__captchaResets++ }, remove() {},
}`

async function openWithCaptcha(path) {
  const { page, context, errors } = await open(null)
  await page.route('https://challenges.cloudflare.com/**', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_TURNSTILE }))
  await page.goto(suite.url + path, { waitUntil: 'networkidle' })
  return { page, context, errors }
}
const submitButton = (page, name) => page.locator(`form button[type=submit]:has-text("${name}")`)

describe('sign-in security check (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset('busy'))

  test('off by default: no widget, no script, sign-in works as before', async () => {
    const { page } = await openWithCaptcha('/login')
    await hydrated(page, 'form button[type=submit]')
    assert.equal(await page.locator('[data-testid=captcha]').count(), 0)
    assert.equal(await page.evaluate(() => !!document.querySelector('script[src*="challenges.cloudflare.com"]')), false)
    await page.fill('#login-email', 'buyer.a@example.com'); await page.fill('#login-password', FIXTURE_PASSWORD)
    await submitButton(page, 'Sign in').click()
    await until(() => !new URL(page.url()).pathname.startsWith('/login'), 8000)
    assert.equal(new URL(page.url()).pathname, '/account')
  })

  test('on: sign-in waits for the check, sends the token, and needs a fresh one after a failure', async () => {
    api.setCaptcha('0x4AAAAAAAfixture')
    const { page, errors } = await openWithCaptcha('/login')
    await hydrated(page, 'form button[type=submit]')
    await page.waitForSelector('[data-testid=fake-turnstile]')
    assert.equal(await page.evaluate(() => window.__captchaKey), '0x4AAAAAAAfixture')
    assert.equal(await submitButton(page, 'Sign in').isDisabled(), true)

    // A wrong password with a passing check: the error shows and the widget is reset for the next try.
    await page.fill('#login-email', 'buyer.a@example.com'); await page.fill('#login-password', 'not-the-password1')
    await page.click('[data-testid=fake-turnstile]')
    await submitButton(page, 'Sign in').click()
    await until(async () => (await page.locator('form [role=alert]').count()) > 0)
    assert.equal(await text(page.locator('form [role=alert]').first()), 'Email or password is incorrect.')
    assert.equal(await page.evaluate(() => window.__captchaResets), 1)
    assert.equal(await submitButton(page, 'Sign in').isDisabled(), true)

    await page.fill('#login-password', FIXTURE_PASSWORD)
    await page.click('[data-testid=fake-turnstile]')
    await submitButton(page, 'Sign in').click()
    await until(() => !new URL(page.url()).pathname.startsWith('/login'), 8000)
    assert.equal(new URL(page.url()).pathname, '/account')
    const logins = api.requests(r => r.method === 'POST' && r.path === '/api/auth/login')
    assert.deepEqual(logins.map(r => r.body.captchaToken), ['fixture-captcha-pass', 'fixture-captcha-pass'])
    assert.deepEqual(errors, [])
  })

  test('on: sign-up sends the token too', async () => {
    api.setCaptcha('0x4AAAAAAAfixture')
    const { page } = await openWithCaptcha('/register')
    await hydrated(page, 'form button[type=submit]')
    await page.waitForSelector('[data-testid=fake-turnstile]')
    await page.fill('#reg-name', 'New Buyer'); await page.fill('#reg-email', 'captcha.buyer@example.com')
    await page.fill('#reg-password', 'brand-new-Pass1'); await page.fill('#reg-confirm', 'brand-new-Pass1')
    await page.check('form input[type=checkbox]')
    assert.equal(await submitButton(page, 'Create account').isDisabled(), true)
    await page.click('[data-testid=fake-turnstile]')
    await submitButton(page, 'Create account').click()
    await until(() => new URL(page.url()).pathname === '/account', 8000)
    assert.equal(new URL(page.url()).pathname, '/account')
    const [reg] = api.requests(r => r.method === 'POST' && r.path === '/api/auth/register')
    assert.equal(reg.body.captchaToken, 'fixture-captcha-pass')
  })

  test('on, but the widget cannot load: a clear message and no way to submit without the check', async () => {
    api.setCaptcha('0x4AAAAAAAfixture')
    const { page } = await open(null)
    await page.route('https://challenges.cloudflare.com/**', route => route.abort('failed'))
    await page.goto(suite.url + '/login', { waitUntil: 'networkidle' })
    await hydrated(page, 'form button[type=submit]')
    await page.waitForSelector('[data-testid=captcha] [role=alert]')
    assert.match(await text(page.locator('[data-testid=captcha] [role=alert]')), /security check could not load/)
    assert.equal(await submitButton(page, 'Sign in').isDisabled(), true)
  })
})
