// Unit tests for the error card wording (src/lib/errorDisplay.ts → ErrorState / FormAlert) and for the client
// not refreshing the ordinary sign-in when the Marketplace Admin staff session has ended (401 STAFF_REAUTH).
import { afterEach, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const errorDisplay = await import('../../src/lib/errorDisplay.ts')
const { describeError, staffSignInPath, STAFF_REAUTH_TITLE, STAFF_REAUTH_MESSAGE, FORBIDDEN_TITLE } = await import('../../src/lib/errorDisplay.ts')
const { adminUserChangeError, adminUserChangeSignInPath } = await import('../../src/lib/adminUserChange.js')
const { request, beginAuthentication, acceptAuthentication } = await import('../../src/api/client.js')

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const realFetch = globalThis.fetch
let paths
const fakeApi = (adminReply) => {
  paths = []
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url, 'http://localhost').pathname
    paths.push(`${init.method} ${path}`)
    if (path === '/api/auth/refresh') return json(200, { data: { accessToken: 'token-2' } })
    return adminReply()
  }
}
beforeEach(() => acceptAuthentication({ accessToken: 'token-1' }, beginAuthentication()))
afterEach(() => { globalThis.fetch = realFetch })

describe('API client and the staff session (unit)', () => {
  test('401 STAFF_REAUTH is returned to the page without refreshing the ordinary sign-in', async () => {
    fakeApi(() => json(401, { error: { code: 'STAFF_REAUTH', message: 'Staff reauthentication is required.' } }))
    await assert.rejects(request('PATCH', '/api/admin/sellers/s1', { body: { status: 'approved' } }), (e) => e.status === 401 && e.code === 'STAFF_REAUTH')
    assert.deepEqual(paths, ['PATCH /api/admin/sellers/s1'])
  })
  test('an ordinary 401 still refreshes once and retries', async () => {
    let n = 0
    fakeApi(() => (++n === 1 ? json(401, { error: { code: 'UNAUTHENTICATED', message: 'Please sign in to continue.' } }) : json(200, { data: { ok: true } })))
    assert.deepEqual((await request('GET', '/api/admin/stats')).data, { ok: true })
    assert.deepEqual(paths, ['GET /api/admin/stats', 'POST /api/auth/refresh', 'GET /api/admin/stats'])
  })
})

describe('error card wording (unit)', () => {
  const staff = { status: 401, code: 'STAFF_REAUTH', message: 'Staff reauthentication is required.' }
  test('STAFF_REAUTH: session-ended title, Authenticator message, Sign in again (no Try again)', () => {
    const v = describeError(staff)
    assert.equal(v.title, 'Your admin session has ended')
    assert.equal(v.message, 'Sign in again with your Authenticator code to continue.')
    assert.equal(v.action, 'sign-in')
    assert.equal(describeError(staff, 'Custom page title').title, STAFF_REAUTH_TITLE)
  })
  test('the sign-in link is the existing login page and returns to the current page', () => {
    assert.equal(staffSignInPath('/admin/sellers?status=pending'), '/login?next=%2Fadmin%2Fsellers%3Fstatus%3Dpending')
    assert.equal(staffSignInPath(''), '/login?next=%2Fadmin')
  })
  test('403: no-access title, no Try again', () => {
    const v = describeError({ status: 403, code: 'FORBIDDEN', message: 'You do not have permission for this action.' })
    assert.equal(v.title, 'You don’t have access to this page')
    assert.equal(v.title, FORBIDDEN_TITLE)
    assert.equal(v.action, null)
  })
  test('other errors keep "Something went wrong" with Try again', () => {
    for (const e of [{ status: 500, code: 'HTTP_500', message: 'x' }, { status: 401, code: 'UNAUTHENTICATED', message: 'x' }, { status: 409, code: 'CONFLICT' }, null]) {
      const v = describeError(e)
      assert.equal(v.title, 'Something went wrong', JSON.stringify(e))
      assert.equal(v.action, 'retry')
    }
    assert.equal(describeError({ code: 'NETWORK_ERROR' }).title, 'You appear to be offline')
    assert.equal(describeError({ status: 404 }).title, 'We couldn’t find that')
  })
  test('Users page, FormAlert and ErrorState share one staff-session message and button', () => {
    assert.equal(adminUserChangeError({ status: 401, code: 'STAFF_REAUTH' }).message, STAFF_REAUTH_MESSAGE)
    assert.equal(adminUserChangeSignInPath, staffSignInPath('/admin/users'))
    const ui = readFileSync(new URL('../../src/components/ui.tsx', import.meta.url), 'utf8')
    assert.match(ui, /describeError\(error, title, usePathname\(\)\)/)
    assert.match(ui, /isStaffReauth\(error\)\) return <div className="vb-form-error" role="alert">\{STAFF_REAUTH_MESSAGE\} <button type="button" onClick=\{signInAgain\}>\{SIGN_IN_AGAIN\}<\/button>/)
  })
})

describe('error card fixes from the states audit (unit)', () => {
  const { backLinkFor, CLIENT_FALLBACK_MESSAGE } = errorDisplay
  test('"Something went wrong" is not repeated as the message', () => {
    for (const e of [{ status: 500, message: CLIENT_FALLBACK_MESSAGE }, { status: 502 }, {}]) {
      const v = describeError(e)
      assert.equal(v.title, 'Something went wrong')
      assert.doesNotMatch(v.message, /something went wrong/i)
    }
    assert.equal(describeError({ status: 500, message: 'Payments are not configured.' }).message, 'Payments are not configured.')
  })
  test('a page title like "This item isn’t available" is used only for a real 404', () => {
    assert.equal(describeError({ status: 404, code: 'NOT_FOUND' }, 'This item isn’t available').title, 'This item isn’t available')
    for (const e of [{ status: 500, message: CLIENT_FALLBACK_MESSAGE }, { status: 0, code: 'NETWORK_ERROR', message: 'offline' }]) assert.notEqual(describeError(e, 'This item isn’t available').title, 'This item isn’t available')
  })
  test('404 inside Marketplace Admin / My Shop Dashboard goes back to that dashboard', () => {
    assert.deepEqual(describeError({ status: 404 }, undefined, '/admin/sellers').back, { label: 'Back to Marketplace Admin', href: '/admin' })
    assert.deepEqual(backLinkFor('/studio/products/p1'), { label: 'Back to My Shop Dashboard', href: '/studio' })
    for (const p of ['/product/x', '/', null, '/administrator', '/studios']) assert.deepEqual(backLinkFor(p), { label: 'Browse the marketplace', href: '/products' })
  })
  test('Home shows one error card when the catalog cannot load', () => {
    const home = readFileSync(new URL('../../src/views/Home.tsx', import.meta.url), 'utf8')
    assert.match(home, /loadError \? <HomeSection><ErrorState error=\{loadError\} onRetry=\{retryFailed\} \/><\/HomeSection>/)
  })
})

test('a page’s own title is kept for 403 (order page: "Sign in to see this order") but never hides a staff-session ending', () => {
  const forbidden = { status: 403, code: 'FORBIDDEN', message: 'You do not have access to this order.' }
  const v = describeError(forbidden, 'Sign in to see this order')
  assert.equal(v.title, 'Sign in to see this order')
  assert.equal(v.message, 'You do not have access to this order.')
  assert.equal(v.action, null)
  assert.equal(describeError(forbidden).title, 'You don’t have access to this page')
  assert.equal(describeError({ status: 401, code: 'STAFF_REAUTH' }, 'Sign in to see this order').title, 'Your admin session has ended')
  assert.equal(describeError({ status: 500, message: 'x' }, 'Sign in to see this order').title, 'Something went wrong')
  assert.match(readFileSync(new URL('../../src/views/Checkout.tsx', import.meta.url), 'utf8'), /title=\{res\.error\.status === 403 \? t\('ord\.signIn'\) : undefined\}/)
  assert.match(readFileSync(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8'), /'ord\.signIn': 'Sign in to see this order'/)
})
