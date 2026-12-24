import { beforeEach, describe, expect, mock, test } from 'bun:test'

// Imported only in the child process. The fake database knows no accounts, so each allowed sign-in attempt is a 401.
const LOGIN_LIMIT = 20
const config: any = {}
const sql: any = (strings: TemplateStringsArray) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  if (text.startsWith('select * from users where email')) return Promise.resolve([])
  // The session-revocation work (PR #64 onward) adds these two calls to sign-in.
  if (text.startsWith('select login_allowed(')) return Promise.resolve([{ allowed: true }])
  if (text.startsWith('select record_login_failure(')) return Promise.resolve([])
  throw new Error(`Unexpected fixture SQL: ${text}`)
}
sql.begin = async () => { throw new Error('No transaction is expected in this suite') }
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }

const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in this suite') })
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_fixture`, audit: mock(async () => {}), getSettings: async () => ({ platformFeeRate: 0.05 }), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/connect-onboarding', () => ({ startConnectOnboarding: forbiddenExternal, refreshConnectStatus: forbiddenExternal }))
mock.module('../src/lib/services', () => ({
  stripe: forbiddenExternal, stripeEnabled: () => false, sendMail: mock(async () => {}), mailLayout: (_title: string, body: string) => body,
  storeFile: forbiddenExternal, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')

const socket = (address: string) => ({ requestIP: () => ({ address }) })
const login = async (forwarded: string | undefined, server?: ReturnType<typeof socket>) => (await handle(new Request('http://api.test/api/auth/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }) },
  body: JSON.stringify({ email: 'nobody@example.test', password: crypto.randomUUID() }),
}), server)).status

beforeEach(() => {
  for (const key of Object.keys(config)) delete config[key]
  Object.assign(config, { jwtSecret: crypto.randomUUID(), accessTtlSec: 900, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test', cookieSameSite: 'Lax', nodeEnv: 'test', trustedProxyHops: 0 })
})

describe('auth rate limit and x-forwarded-for', () => {
  test('changing the header on every request does not reset the limit', async () => {
    const server = socket('203.0.113.10')
    for (let i = 0; i < LOGIN_LIMIT; i++) expect(await login(`198.51.100.${i}`, server)).toBe(401)
    expect(await login('198.51.100.200', server)).toBe(429)
    expect(await login(undefined, server)).toBe(429)
  }, 30_000)
  test('without a server every request shares the local limit, whatever the header says', async () => {
    for (let i = 0; i < LOGIN_LIMIT; i++) expect(await login(`198.51.100.${i}`)).toBe(401)
    expect(await login('198.51.100.200')).toBe(429)
  }, 30_000)
  test('another connection address still has its own limit', async () => {
    const first = socket('203.0.113.20')
    for (let i = 0; i <= LOGIN_LIMIT; i++) await login(undefined, first)
    expect(await login(undefined, first)).toBe(429)
    expect(await login(undefined, socket('203.0.113.21'))).toBe(401)
  }, 30_000)
  test('behind one trusted proxy, addresses the client adds on the left do not reset the limit', async () => {
    config.trustedProxyHops = 1
    const proxy = socket('203.0.113.30')
    for (let i = 0; i < LOGIN_LIMIT; i++) expect(await login(`198.51.100.${i}, 192.0.2.50`, proxy)).toBe(401)
    expect(await login('198.51.100.200, 192.0.2.50', proxy)).toBe(429)
  }, 30_000)
  test('behind one trusted proxy, each real client has its own limit', async () => {
    config.trustedProxyHops = 1
    const proxy = socket('203.0.113.31')
    for (let i = 0; i <= LOGIN_LIMIT; i++) await login('192.0.2.60', proxy)
    expect(await login('192.0.2.60', proxy)).toBe(429)
    expect(await login('192.0.2.61', proxy)).toBe(401)
  }, 30_000)
})
