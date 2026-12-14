// MOCK-BACKED browser tests: sign-in, sessions and route protection, driving the production build of apps/web against the
// in-memory fixture API (tests/support/fixture-api). They verify the frontend's behaviour; they are not end-to-end
// integration with the real API or PostgreSQL. All accounts are synthetic.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'
import { FIXTURE_PASSWORD } from '../support/fixture-api/server.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite

async function signIn(page, email, password = FIXTURE_PASSWORD) {
  await hydrated(page, 'form button[type=submit]')
  await page.fill('#login-email', email); await page.fill('#login-password', password)
  await page.click('form button[type=submit]:has-text("Sign in")')
  // The form's own alert: Next.js also puts an empty role=alert route announcer on every page.
  await until(async () => !new URL(page.url()).pathname.startsWith('/login') || (await page.locator('form [role=alert]').count()) > 0, 8000)
  await page.waitForLoadState('networkidle')
}
const pathOf = (page) => { const u = new URL(page.url()); return u.pathname + u.search }

describe('authentication (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset('busy'))

  test('each role lands in its own area after signing in', async () => {
    for (const [email, home] of [['buyer.a@example.com', '/account'], ['seller.a@example.com', '/studio'], ['superadmin@example.com', '/admin']]) {
      const { page } = await open('/login')
      await signIn(page, email)
      assert.equal(new URL(page.url()).pathname, home, email)
    }
  })

  test('a wrong password shows the API message and creates no session', async () => {
    const { page } = await open('/login')
    await signIn(page, 'buyer.a@example.com', 'not-the-password1')
    assert.equal(await text(page.locator('form [role=alert]')), 'Email or password is incorrect.')
    assert.equal(new URL(page.url()).pathname, '/login'); assert.equal(api.stats.logins, 0)
  })

  test('a disabled account is refused with the API message', async () => {
    const { page } = await open('/login')
    await signIn(page, 'disabled@example.com')
    assert.match(await text(page.locator('form [role=alert]')), /has been disabled/)
  })

  test('registration signs a new buyer in; an existing email is a field error', async () => {
    const fill = async (page, email) => {
      await hydrated(page, 'form button[type=submit]')
      await page.fill('#reg-name', 'New Buyer'); await page.fill('#reg-email', email)
      await page.fill('#reg-password', 'brand-new-Pass1'); await page.fill('#reg-confirm', 'brand-new-Pass1')
      await page.check('form input[type=checkbox]'); await page.click('form button[type=submit]:has-text("Create account")')
      await page.waitForTimeout(600)
    }
    const taken = await open('/register'); await fill(taken.page, 'buyer.a@example.com')
    assert.match(await text(taken.page.locator('#reg-email-err, [id$="email-err"]')), /already exists/)
    const fresh = await open('/register'); await fill(fresh.page, 'new.buyer@example.com')
    assert.equal(new URL(fresh.page.url()).pathname, '/account')
  })

  test('a reload restores the session with exactly one refresh', async () => {
    const { page } = await open('/login'); await signIn(page, 'buyer.a@example.com')
    const before = api.stats.refresh
    await page.reload({ waitUntil: 'networkidle' })
    assert.equal(api.stats.refresh - before, 1); assert.equal(api.stats.refreshReuse, 0)
    assert.ok(await until(async () => /Avery/.test(await text(page.locator('header button[aria-haspopup=menu]')))), 'signed-in header after reload')
  })

  test('an expired access token is refreshed once and the request retried, without leaving the page', async () => {
    const { page } = await open('/login'); await signIn(page, 'superadmin@example.com')
    await page.goto(suite.url + '/admin/orders', { waitUntil: 'networkidle' })
    api.expireAccessTokens(); api.clearRequests(); const before = api.stats.refresh
    await page.fill('main input[type=search]', 'ord_sample_5')
    await until(async () => (await page.locator('table tbody tr').count()) === 1)
    const searches = api.requests((r) => r.path === '/api/admin/orders' && r.query.q === 'ord_sample_5')
    assert.equal(api.stats.refresh - before, 1, 'one refresh'); assert.equal(searches.length, 2, 'the 401 and the retry')
    assert.equal(new URL(page.url()).pathname, '/admin/orders')
  })

  test('a revoked session sends the user to sign in and remembers where they were going', async () => {
    const { page } = await open('/login'); await signIn(page, 'seller.a@example.com')
    api.revokeRefreshTokens(); api.expireAccessTokens()
    await page.goto(suite.url + '/studio/orders', { waitUntil: 'networkidle' })
    await until(async () => new URL(page.url()).pathname === '/login')
    assert.equal(pathOf(page), '/login?next=%2Fstudio%2Forders')
  })

  test('signing out revokes the session on the server', async () => {
    const { page } = await open('/login'); await signIn(page, 'buyer.a@example.com')
    await page.goto(suite.url + '/', { waitUntil: 'networkidle' })
    await page.click('header button[aria-haspopup=menu]'); await page.click('[role=menu] button:has-text("Sign out")')
    await until(() => api.stats.logouts === 1)
    await page.reload({ waitUntil: 'networkidle' })
    assert.ok(await page.locator('header a:has-text("Sign in")').count() > 0, 'signed out after reload')
    assert.ok(api.stats.refreshRejected >= 1, 'the old refresh token no longer works')
  })

  test('after signing in, only same-site "next" paths are followed', async () => {
    const evil = await open('/login?next=' + encodeURIComponent('//evil.example/steal'))
    await signIn(evil.page, 'buyer.a@example.com')
    assert.equal(new URL(evil.page.url()).host, new URL(suite.url).host); assert.equal(new URL(evil.page.url()).pathname, '/account')
    const ok = await open('/login?next=' + encodeURIComponent('/account/saved'))
    await signIn(ok.page, 'buyer.a@example.com')
    assert.equal(new URL(ok.page.url()).pathname, '/account/saved')
  })

  test('protected areas redirect by role', async () => {
    const anonymous = await open('/studio')
    await until(async () => new URL(anonymous.page.url()).pathname === '/login')
    assert.equal(pathOf(anonymous.page), '/login?next=%2Fstudio')
    for (const [email, path, expected] of [['buyer.a@example.com', '/studio', '/sell'], ['buyer.a@example.com', '/admin', '/sell'], ['seller.a@example.com', '/admin', '/studio'], ['superadmin@example.com', '/studio', '/admin']]) {
      const { page } = await open('/login'); await signIn(page, email)
      await page.goto(suite.url + path, { waitUntil: 'networkidle' })
      await until(async () => new URL(page.url()).pathname === expected)
      assert.equal(new URL(page.url()).pathname, expected, `${email} → ${path}`)
    }
  })

  test('two tabs opened together both stay signed in (refresh tokens are single-use)', async () => {
    const { context, page } = await open('/login'); await signIn(page, 'buyer.a@example.com')
    const before = api.stats.refresh
    const [a, b] = await Promise.all([context.newPage(), context.newPage()])
    await Promise.all([a.goto(suite.url + '/account', { waitUntil: 'networkidle' }), b.goto(suite.url + '/account/saved', { waitUntil: 'networkidle' })])
    assert.equal(api.stats.refresh - before, 2, 'one refresh per tab'); assert.equal(api.stats.refreshReuse, 0, 'no refresh token was sent twice')
    for (const p of [a, b]) assert.ok(await until(async () => /Avery/.test(await text(p.locator('header button[aria-haspopup=menu]')))), 'both tabs signed in')
  })

  test('sign-in shows the site logo: in the brand panel on larger screens, above the form on phones', async () => {
    // Live-site review (Dec 2): the sign-in page showed a text wordmark instead of the logo, and on phones, where the brand
    // panel is hidden, it showed no brand at all.
    for (const [width, height] of [[1280, 800], [390, 844]]) {
      const { page } = await open('/login', { width, height })
      const logos = page.locator('main a[aria-label$=" home"] img[alt$="by Voxlumedia"]')
      let visible = 0
      for (let i = 0; i < await logos.count(); i++) if (await logos.nth(i).isVisible()) visible++
      assert.equal(visible, 1, `${width} px: one visible logo`)
    }
  })

  test('/studio and /admin never start as a blank page: the server-rendered page says it is checking the account', async () => {
    // Live-site review (Dec 2): /studio rendered a blank page. Once the app has loaded it redirects (see "protected areas
    // redirect by role"); before that, the server-rendered page was empty.
    for (const path of ['/studio', '/admin']) {
      const html = await (await fetch(suite.url + path)).text()
      assert.match(html, /Checking your account/, path)
    }
  })

  test('Open Your Shop asks for four details only and sends nothing else', async () => {
    const { page } = await open('/sell')
    await hydrated(page, '.vb-sell-form form button[type=submit]')
    for (const gone of ['City', 'State', 'What do you make?']) assert.equal(await page.locator('.vb-sell-form').getByLabel(gone, { exact: true }).count(), 0, gone)
    api.clearRequests()
    await page.check('.vb-check-row input'); await page.click('.vb-sell-form form button[type=submit]')
    assert.match(await text(page.locator('.vb-sell-form form')), /at least 3 characters/)
    assert.equal(api.requests((r) => r.path === '/api/seller/applications').length, 0, 'checked locally first')
    await page.locator('.vb-sell-form').getByLabel('Shop name').fill('Handmade by Anna'); await page.locator('.vb-sell-form').getByLabel('Your name').fill('Anna Lee')
    await page.locator('.vb-sell-form').getByLabel('Email').fill('buyer.a@example.com'); await page.locator('.vb-sell-form').getByLabel('Password').fill('Pottery2026')
    await page.click('.vb-sell-form form button[type=submit]')
    await until(async () => api.requests((r) => r.path === '/api/seller/applications').length > 0, 5000)
    const [req] = api.requests((r) => r.path === '/api/seller/applications')
    assert.deepEqual(Object.keys(req.body).sort(), ['email', 'fullName', 'password', 'shopName'])
    // The API's field error lands on the email field ("An account with this email exists. Sign in first.").
    await until(async () => (await page.locator('.vb-sell-form').getByLabel('Email').getAttribute('aria-invalid')) === 'true', 5000)
    assert.match(await text(page.locator('.vb-sell-form form')), /An account with this email exists/)
  })
})
