import { afterEach, describe, expect, test } from 'bun:test'
import { createCaptchaVerifier, SITEVERIFY_URL } from '../src/lib/turnstile'
import { loadEnv } from '../src/lib/env'
import { Router, ApiError } from '../src/lib/http'
import { authCaptcha, authLimiter, authRoutes } from '../src/routes/auth'

const TOKEN = 'XXXX.DUMMY.TOKEN.XXXX-valid_token'
const keys = { siteKey: '0x4AAAAAAAsite', secretKey: '0x4AAAAAAAsecret' }
const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status })

describe('Turnstile verifier', () => {
  test('is off without both keys and then lets every request through', async () => {
    const v = createCaptchaVerifier({ siteKey: '', secretKey: '' }, { fetch: async () => { throw new Error('must not call') } })
    expect(v.enabled).toBe(false)
    expect(v.siteKey).toBeNull()
    expect(await v.verify(undefined)).toBe('ok')
  })
  test('sends the secret, token and visitor IP to Cloudflare and accepts success', async () => {
    let seen: { url: string; body: string } | null = null
    const v = createCaptchaVerifier(keys, { fetch: async (url, init) => { seen = { url, body: String(init.body) }; return new Response(JSON.stringify({ success: true })) } })
    expect(v.siteKey).toBe(keys.siteKey)
    expect(await v.verify(TOKEN, '203.0.113.9')).toBe('ok')
    expect(seen!.url).toBe(SITEVERIFY_URL)
    const params = new URLSearchParams(seen!.body)
    expect(params.get('secret')).toBe(keys.secretKey)
    expect(params.get('response')).toBe(TOKEN)
    expect(params.get('remoteip')).toBe('203.0.113.9')
  })
  test('a missing, malformed, expired or reused token fails without leaking it', async () => {
    const logs: string[] = []
    const v = createCaptchaVerifier(keys, { fetch: reply(200, { success: false, 'error-codes': ['timeout-or-duplicate'] }), log: l => logs.push(JSON.stringify(l)) })
    expect(await v.verify(undefined)).toBe('failed')
    expect(await v.verify('short')).toBe('failed')
    expect(await v.verify('has spaces and <tags> in it')).toBe('failed')
    expect(await v.verify(TOKEN)).toBe('failed')
    expect(logs.join()).not.toContain(TOKEN)
  })
  test('Cloudflare trouble or our own wrong secret keeps sign-in open and is logged without secrets', async () => {
    const logs: string[] = []
    const log = (l: Record<string, unknown>) => logs.push(JSON.stringify(l))
    expect(await createCaptchaVerifier(keys, { fetch: reply(503, {}), log }).verify(TOKEN)).toBe('unavailable')
    expect(await createCaptchaVerifier(keys, { fetch: reply(200, { success: false, 'error-codes': ['invalid-input-secret'] }), log }).verify(TOKEN)).toBe('unavailable')
    expect(await createCaptchaVerifier(keys, { fetch: async () => { throw new TypeError('network') }, log }).verify(TOKEN)).toBe('unavailable')
    const slow = createCaptchaVerifier(keys, { timeoutMs: 10, log, fetch: (_u, init) => new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))) })
    expect(await slow.verify(TOKEN)).toBe('unavailable')
    expect(logs.some(l => l.includes('captcha_misconfigured'))).toBe(true)
    expect(logs.some(l => l.includes('timeout'))).toBe(true)
    expect(logs.join()).not.toContain(keys.secretKey)
    expect(logs.join()).not.toContain(TOKEN)
  })
})

describe('Turnstile configuration', () => {
  const base = { NODE_ENV: 'test' }
  test('both keys or neither', () => {
    expect(loadEnv(base).turnstile).toEqual({ siteKey: '', secretKey: '' })
    expect(loadEnv({ ...base, TURNSTILE_SITE_KEY: 'a', TURNSTILE_SECRET_KEY: 'b' }).turnstile).toEqual({ siteKey: 'a', secretKey: 'b' })
    expect(() => loadEnv({ ...base, TURNSTILE_SITE_KEY: 'a' })).toThrow(/TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set together/)
    expect(() => loadEnv({ ...base, TURNSTILE_SECRET_KEY: 'b' })).toThrow(/set together/)
  })
  test('the error names the settings, never the value', () => {
    try { loadEnv({ ...base, TURNSTILE_SECRET_KEY: 'super-secret-value' }); throw new Error('expected a throw') }
    catch (e) { expect(String(e)).not.toContain('super-secret-value') }
  })
})

describe('sign-in and sign-up routes', () => {
  const original = authCaptcha.verifier
  afterEach(() => { authCaptcha.verifier = original; authLimiter.clear() })
  const router = new Router(); authRoutes(router)
  const call = async (method: string, path: string, body?: unknown) => {
    const m = router.match(method, path)
    if (!m || m === 'method') throw new Error('no route ' + path)
    const ctx: any = { body, ip: '198.51.100.7', params: m.params, cookies: {}, setCookie: [], req: new Request('http://api.test' + path, { method }) }
    try { return { data: await m.handler(ctx) } } catch (e) { if (e instanceof ApiError) return { error: e }; throw e }
  }
  test('the sign-in pages learn whether to show the check, and only the public key', async () => {
    authCaptcha.verifier = createCaptchaVerifier(keys)
    expect((await call('GET', '/api/auth/captcha')).data).toEqual({ provider: 'turnstile', siteKey: keys.siteKey })
    authCaptcha.verifier = createCaptchaVerifier({ siteKey: '', secretKey: '' })
    expect((await call('GET', '/api/auth/captcha')).data).toEqual({ provider: null, siteKey: null })
  })
  test('a failed check stops sign-in and sign-up before any database work', async () => {
    const seen: unknown[] = []
    authCaptcha.verifier = { enabled: true, siteKey: 'k', verify: async (t, ip) => { seen.push([t, ip]); return 'failed' } }
    for (const path of ['/api/auth/login', '/api/auth/register']) {
      const { error } = await call('POST', path, { email: 'a@example.com', password: 'whatever1', fullName: 'A', captchaToken: 'bad' })
      expect(error?.status).toBe(422)
      expect(error?.code).toBe('CAPTCHA_FAILED')
      expect(error?.details?.[0]?.field).toBe('captchaToken')
    }
    expect(seen).toEqual([['bad', '198.51.100.7'], ['bad', '198.51.100.7']])
  })
  test('the per-IP limit still applies before the check', async () => {
    let checks = 0
    authCaptcha.verifier = { enabled: true, siteKey: 'k', verify: async () => { checks++; return 'failed' } }
    for (let i = 0; i < 20; i++) await call('POST', '/api/auth/login', {})
    const { error } = await call('POST', '/api/auth/login', {})
    expect(error?.status).toBe(429)
    expect(checks).toBe(20)
  })
})
