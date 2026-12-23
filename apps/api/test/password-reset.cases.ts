import { afterEach, describe, expect, mock, test } from 'bun:test'

// Imported only in the child process: a fake database records the reset calls; no PostgreSQL, Resend or Cloudflare.
const calls: { text: string; values: unknown[] }[] = []
let failWith: string | null = null
const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text) return { fragment: text }
  calls.push({ text, values })
  if (text.startsWith('select request_password_reset(')) {
    if (failWith) return Promise.reject(Object.assign(new Error('db'), { code: failWith, errno: failWith }))
    return Promise.resolve([{ request_password_reset: null }])
  }
  throw new Error(`Unexpected fixture SQL: ${text}`)
}
sql.begin = async () => { throw new Error('No transaction is expected in this suite') }
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }
const forbidden = mock(async () => { throw new Error('External calls are forbidden in this suite') })
mock.module('../src/lib/env', () => ({ env: { webUrl: 'http://web.test', refreshTtlSec: 60, cookieSameSite: 'Lax', cookieSecure: false, passwordResetEnabled: false } }))
mock.module('../src/lib/db', () => ({ sql, uid: (p: string) => `${p}_fixture`, audit: mock(async () => {}), getSettings: async () => ({}), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v }))
mock.module('../src/lib/services', () => ({ sendMail: mock(async () => {}), mailLayout: (_t: string, b: string) => b, stripe: forbidden, stripeEnabled: () => false, storeFile: forbidden, verifyStripeSignature: forbidden, verifyStripeWebhook: forbidden, UPLOAD_DIR: '' }))
globalThis.fetch = forbidden as unknown as typeof fetch

const { Router, ApiError } = await import('../src/lib/http')
const { authRoutes, authLimiter, authCaptcha, passwordReset } = await import('../src/routes/auth')
const router = new Router(); authRoutes(router)
async function call(method: string, path: string, body?: unknown, ip = '198.51.100.20') {
  const m = router.match(method, path)
  if (!m || m === 'method') throw new Error('no route ' + path)
  const ctx: any = { body, ip, params: m.params, cookies: {}, setCookie: [], req: new Request('http://api.test' + path, { method }) }
  try { return { data: await m.handler(ctx) as any, ctx } } catch (e) { if (e instanceof ApiError) return { error: e, ctx }; throw e }
}
const resets = () => calls.filter(c => c.text.startsWith('select request_password_reset('))
const originalCaptcha = authCaptcha.verifier

describe('password reset requests (isolated, no database)', () => {
  afterEach(() => { calls.length = 0; failWith = null; authLimiter.clear(); passwordReset.enabled = false; authCaptcha.verifier = originalCaptcha })

  test('off by default: a uniform 503 before any lookup or queue write, and the pages are told it is off', async () => {
    expect((await call('GET', '/api/auth/password-reset')).data).toEqual({ available: false })
    const errors: { code?: string; message?: string }[] = []
    for (const body of [{ email: 'buyer@example.com' }, { email: 'nobody@example.com' }, {}, { email: null }]) {
      const { error } = await call('POST', '/api/auth/password-reset', body)
      expect(error?.status).toBe(503)
      expect(error?.code).toBe('PASSWORD_RESET_UNAVAILABLE')
      errors.push({ code: error?.code, message: error?.message })
    }
    expect(new Set(errors.map(e => JSON.stringify(e))).size).toBe(1)
    expect(calls).toEqual([])
  })

  test('on: queues through the database function and answers the same for known and unknown emails', async () => {
    passwordReset.enabled = true
    expect((await call('GET', '/api/auth/password-reset')).data).toEqual({ available: true })
    const a = await call('POST', '/api/auth/password-reset', { email: '  Buyer@Example.com ' })
    const b = await call('POST', '/api/auth/password-reset', { email: 'nobody@example.com' })
    expect(a.data).toEqual({ requested: true })
    expect(b.data).toEqual(a.data)
    expect(a.ctx.setCookie).toEqual([])
    expect(resets().map(c => c.values)).toEqual([['buyer@example.com'], ['nobody@example.com']])
  })

  test('on: a bad email is a field error and queues nothing', async () => {
    passwordReset.enabled = true
    const { error } = await call('POST', '/api/auth/password-reset', { email: 'not-an-email' })
    expect(error?.status).toBe(422)
    expect(error?.details?.[0]?.field).toBe('email')
    expect(resets()).toEqual([])
  })

  test('on: limited per address (5 per 10 minutes) with Retry-After', async () => {
    passwordReset.enabled = true
    for (let i = 0; i < 5; i++) expect((await call('POST', '/api/auth/password-reset', { email: 'a@example.com' })).data).toEqual({ requested: true })
    const { error } = await call('POST', '/api/auth/password-reset', { email: 'a@example.com' })
    expect(error?.status).toBe(429)
    expect(error?.headers?.['Retry-After']).toBeDefined()
    expect(resets().length).toBe(5)
    expect((await call('POST', '/api/auth/password-reset', { email: 'a@example.com' }, '198.51.100.99')).data).toEqual({ requested: true })
  })

  test('on: the security check applies when it is turned on', async () => {
    passwordReset.enabled = true
    authCaptcha.verifier = { enabled: true, siteKey: 'k', verify: async (t) => (t === 'good' ? 'ok' : 'failed') }
    const { error } = await call('POST', '/api/auth/password-reset', { email: 'a@example.com', captchaToken: 'bad' })
    expect(error?.code).toBe('CAPTCHA_FAILED')
    expect(resets()).toEqual([])
    expect((await call('POST', '/api/auth/password-reset', { email: 'a@example.com', captchaToken: 'good' })).data).toEqual({ requested: true })
  })

  test('on, but the database grant (0011) is missing: 503, not a crash', async () => {
    passwordReset.enabled = true
    for (const code of ['42501', '42883']) {
      failWith = code
      const { error } = await call('POST', '/api/auth/password-reset', { email: 'a@example.com' })
      expect(error?.status).toBe(503)
      expect(error?.code).toBe('PASSWORD_RESET_UNAVAILABLE')
    }
  })
})
