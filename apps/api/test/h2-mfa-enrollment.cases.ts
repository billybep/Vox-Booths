import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from 'bun:test'

// Imported only in the child process. The fake database follows staff_mfa_begin (0008) and staff_mfa_confirm_v2 (0013)
// (SHA 633ff209...). All values are synthetic; any write or unknown SQL fails the request.
const config: any = {}
const TOKEN = 'a'.repeat(64), SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', GOOD_CODE = '123456', WRONG_CODE = '654321'
const URI = `otpauth://totp/VoxBazaar:staff@example.test?secret=${SECRET}&issuer=VoxBazaar&algorithm=SHA1&digits=6&period=30`
const dbError = (sqlState: string, message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { errno: sqlState, ...extra })
const queries: { text: string; values: any[] }[] = []
let tokens = new Map<string, { begun: boolean; failed?: number; lockedUntil?: number }>()
const DB_USER = 'usr_staff_from_db'
let failNext: Error | undefined

const sql: any = (strings: TemplateStringsArray, ...values: any[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  queries.push({ text, values })
  if (/^(update|insert|delete)\b/i.test(text)) throw new Error(`Direct write is forbidden: ${text}`)
  const takeFailure = () => { const e = failNext; failNext = undefined; if (e) throw e }
  return (async () => {
    if (text.startsWith('select user_id, secret_base32, otpauth_uri from staff_mfa_begin(')) {
      takeFailure()
      const t = tokens.get(values[0])
      if (!t || t.begun) throw dbError('42501', 'VBX_INVALID_TOKEN: enrollment link is invalid, expired or already used')
      t.begun = true
      return [{ user_id: 'usr_staff', secret_base32: SECRET, otpauth_uri: URI }]
    }
    if (text.startsWith('select staff_mfa_confirm(')) throw new Error('0013 revokes staff_mfa_confirm from vb_app; the API must call v2')
    if (text.startsWith('select confirmed, user_id from staff_mfa_confirm_v2(')) {
      takeFailure()
      const t = tokens.get(values[0])
      if (!t || !t.begun) throw dbError('42501', 'VBX_INVALID_TOKEN: enrollment link is invalid or expired')
      // As 0013: while locked no code is evaluated; an expired lock resets the counter; the 5th wrong code locks for 15 minutes.
      if (t.lockedUntil && t.lockedUntil > Date.now()) return [{ confirmed: false, user_id: null }]
      if (t.lockedUntil) { t.failed = 0; t.lockedUntil = undefined }
      if (values[1] !== GOOD_CODE) { t.failed = (t.failed || 0) + 1; if (t.failed >= 5) t.lockedUntil = Date.now() + 15 * 60 * 1000; return [{ confirmed: false, user_id: null }] }
      tokens.delete(values[0])
      return [{ confirmed: true, user_id: DB_USER }]
    }
    if (text.startsWith('select email from users where id =')) return [{ email: 'staff@example.test' }]
    throw new Error(`Unexpected fixture SQL: ${text}`)
  })()
}
// staff_mfa_confirm_v2 commits its failure counter only if it runs in autocommit: a transaction would roll it back.
let beginCalls = 0
sql.begin = async () => { beginCalls++; throw new Error('No transaction is expected on these routes') }
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }

const sendMail = mock(async (_to: string, _subject: string, _html: string) => {})
const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in this suite') })
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_fixture`, audit: mock(async () => {}), getSettings: async () => ({ platformFeeRate: 0.05 }), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/connect-onboarding', () => ({ startConnectOnboarding: forbiddenExternal, refreshConnectStatus: forbiddenExternal }))
mock.module('../src/lib/services', () => ({
  stripe: forbiddenExternal, stripeEnabled: () => false, sendMail, mailLayout: (_t: string, body: string) => body,
  storeFile: forbiddenExternal, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')
const { MAX_ENTRIES, releaseCodeAttempt, reserveCodeAttempt, resetMfaEnrollmentState, tokenKey } = await import('../src/lib/mfa-enrollment-state')

const logged: string[] = []
const original = { error: console.error, log: console.log, warn: console.warn }
beforeEach(() => {
  for (const k of Object.keys(config)) delete config[k]
  Object.assign(config, { jwtSecret: 'h2-contract-unit-tests-only', accessTtlSec: 900, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test', cookieSameSite: 'Lax', nodeEnv: 'test' })
  tokens = new Map([[TOKEN, { begun: false }]]); beginCalls = 0; queries.length = 0; failNext = undefined; logged.length = 0; sendMail.mockClear(); resetMfaEnrollmentState()
  const capture = (...args: unknown[]) => { logged.push(args.map((a) => a instanceof Error ? `${a.message} ${a.stack} ${JSON.stringify(a)}` : typeof a === 'string' ? a : JSON.stringify(a)).join(' ')) }
  console.error = capture; console.log = capture; console.warn = capture
})
afterEach(() => {
  Object.assign(console, original); setSystemTime()
  expect(queries.filter((q) => /^(update|insert|delete)\b/i.test(q.text))).toEqual([])
})

async function post(path: string, body?: unknown, ip = '203.0.113.10') {
  // The client address is the connection address (#77); x-forwarded-for is ignored, so each fake client gets its own.
  const res = await handle(new Request('http://api.test' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }), { requestIP: () => ({ address: ip }) })
  return { status: res.status, cache: res.headers.get('cache-control'), json: await res.json() as any }
}
const begin = (token = TOKEN, ip?: string) => post('/api/admin/mfa/begin', { token }, ip)
const confirm = (code: string, token = TOKEN, ip?: string) => post('/api/admin/mfa/confirm', { token, code }, ip)
const calls = (fn: string) => queries.filter((q) => q.text.includes(`${fn}(`))

describe('POST /api/admin/mfa/begin', () => {
  test('returns only what the setup needs, uncached, through staff_mfa_begin', async () => {
    const res = await begin()
    expect(res.status).toBe(201); expect(res.cache).toBe('no-store')
    expect(res.json.data).toEqual({ secret: SECRET, otpauthUri: URI })
    expect(calls('staff_mfa_begin').map((q) => q.values)).toEqual([[TOKEN]])
  })
  test('a token can begin only once', async () => {
    await begin()
    const again = await begin()
    expect(again.status).toBe(400); expect(again.json.error.code).toBe('INVALID_TOKEN'); expect(again.cache).toBe('no-store')
  })
  test.each([
    [403, 'FORBIDDEN', dbError('42501', 'VBX_FORBIDDEN: account is not active staff')],
    [503, 'AUTH_UNAVAILABLE', dbError('42501', 'permission denied for function staff_mfa_begin')],
  ] as const)('maps to %d %s', async (status, code, error) => {
    failNext = error
    const res = await begin()
    expect(res.status).toBe(status); expect(res.json.error.code).toBe(code); expect(res.cache).toBe('no-store')
  })
  test.each([[{}], [{ token: '' }], [{ token: '   ' }], [{ token: 123 }], [{ token: 'x'.repeat(257) }]])('%p is refused before the database', async (body) => {
    const res = await post('/api/admin/mfa/begin', body)
    expect(res.status).toBe(422); expect(res.json.error.details[0].field).toBe('token'); expect(queries).toEqual([])
  })
})

describe('the token is accepted only in the JSON body', () => {
  test.each(['/api/admin/mfa/begin', '/api/admin/mfa/confirm'])('%s refuses a token in the query string', async (path) => {
    const res = await post(`${path}?token=${TOKEN}`, { token: TOKEN, code: GOOD_CODE })
    expect(res.status).toBe(400); expect(res.json.error.code).toBe('TOKEN_IN_URL'); expect(res.cache).toBe('no-store')
    expect(JSON.stringify(res.json)).not.toContain(TOKEN); expect(queries).toEqual([])
  })
  test('any query string is refused, whatever its case', async () => {
    expect((await post(`/api/admin/mfa/begin?TOKEN=${TOKEN}`, { token: TOKEN })).status).toBe(400)
  })
})

describe('every response is no-store', () => {
  test('validation, malformed JSON, unknown path and wrong method', async () => {
    expect((await post('/api/admin/mfa/confirm', { token: TOKEN, code: 'abc' })).cache).toBe('no-store')
    expect((await post('/api/admin/mfa/begin', '{not json')).cache).toBe('no-store')
    expect((await post('/api/admin/mfa/unknown', {})).cache).toBe('no-store')
    const wrongMethod = await handle(new Request('http://api.test/api/admin/mfa/begin'))
    expect(wrongMethod.status).toBe(405); expect(wrongMethod.headers.get('cache-control')).toBe('no-store')
  })
  test('other admin routes are not affected', async () => {
    const res = await handle(new Request('http://api.test/api/admin/nothing-here'))
    expect(res.headers.get('cache-control')).toBeNull()
  })
})

describe('POST /api/admin/mfa/confirm', () => {
  test('completes enrollment and sends a notification mail without any secret', async () => {
    await begin()
    const res = await confirm(GOOD_CODE)
    expect(res.status).toBe(201); expect(res.json.data).toEqual({ enrolled: true }); expect(res.cache).toBe('no-store')
    expect(calls('staff_mfa_confirm_v2').map((q) => q.values)).toEqual([[TOKEN, GOOD_CODE]])
    expect(sendMail).toHaveBeenCalledTimes(1)
    const [to, subject, html] = sendMail.mock.calls[0]
    expect(to).toBe('staff@example.test'); expect(html).toMatch(/A new authenticator was set up at .*GMT\./)
    for (const secret of [TOKEN, SECRET, GOOD_CODE, 'otpauth']) expect(subject + html).not.toContain(secret)
  })
  test('a wrong code is a 422 on the code field and sends no mail', async () => {
    await begin()
    const res = await confirm(WRONG_CODE)
    expect(res.status).toBe(422); expect(res.json.error.details[0].field).toBe('code'); expect(sendMail).not.toHaveBeenCalled()
  })
  test.each(['12345', '1234567', 'abcdef', '', 123456])('malformed code %p never reaches the database or the limit', async (code) => {
    await begin()
    expect((await post('/api/admin/mfa/confirm', { token: TOKEN, code })).status).toBe(422)
    expect(calls('staff_mfa_confirm_v2')).toEqual([])
  })
  test('a refused token is a 400 and uses no wrong-code attempt', async () => {
    for (let i = 0; i < 6; i++) expect((await confirm(WRONG_CODE, 'b'.repeat(64))).status).toBe(400)
    expect(calls('staff_mfa_confirm_v2')).toHaveLength(6)
  })
  test('after a restart (no begin in this process) the mail still goes to the user the database returns', async () => {
    tokens.set(TOKEN, { begun: true })
    expect((await confirm(GOOD_CODE)).status).toBe(201)
    expect(queries.find((q) => q.text.startsWith('select email from users where id ='))!.values).toEqual([DB_USER])
    expect(sendMail).toHaveBeenCalledTimes(1); expect(logged.join('\n')).not.toContain('mfa_notification_skipped')
  })
  test('the database lock (5 wrong codes, any API instance) answers like a wrong code: 422, no mail, nothing revealed', async () => {
    tokens.set(TOKEN, { begun: true, failed: 5, lockedUntil: Date.now() + 60_000 })
    const res = await confirm(GOOD_CODE)
    expect(res.status).toBe(422); expect(res.json.error.details[0].field).toBe('code'); expect(sendMail).not.toHaveBeenCalled()
    expect(JSON.stringify(res.json)).not.toMatch(/lock/i)
  })
  test('a lockout error from the database (VBX_LOCKED) maps to 429 RATE_LIMITED', async () => {
    await begin(); failNext = dbError('42501', 'VBX_LOCKED: enrollment locked')
    const res = await confirm(GOOD_CODE)
    expect(res.status).toBe(429); expect(res.json.error.code).toBe('RATE_LIMITED'); expect(sendMail).not.toHaveBeenCalled()
  })
  test('staff_mfa_confirm_v2 is never called inside a transaction, so its failure counter commits', async () => {
    await begin(); await confirm(WRONG_CODE); await confirm(WRONG_CODE); await confirm(GOOD_CODE)
    expect(calls('staff_mfa_confirm_v2')).toHaveLength(3)
    expect(beginCalls).toBe(0)
    const source = await Bun.file(new URL('../src/routes/mfa.ts', import.meta.url)).text()
    expect(source).toContain('staff_mfa_confirm_v2'); expect(source).not.toMatch(/\.begin\(|\btx`|BEGIN|SAVEPOINT/)
  })
  test('the API never calls the 0008 staff_mfa_confirm, which 0013 revokes from vb_app', async () => {
    await begin(); await confirm(WRONG_CODE); await confirm(GOOD_CODE)
    expect(queries.filter((q) => q.text.includes('staff_mfa_confirm(')).length).toBe(0)
    expect(calls('staff_mfa_confirm_v2').map((q) => q.values)).toEqual([[TOKEN, WRONG_CODE], [TOKEN, GOOD_CODE]])
  })
  test('a mail failure does not change the result', async () => {
    await begin(); sendMail.mockImplementationOnce(async () => { throw new Error(`provider refused ${TOKEN}`) })
    expect((await confirm(GOOD_CODE)).status).toBe(201)
    await Bun.sleep(0)
    expect(logged.join('\n')).toContain('mfa_notification_error'); expect(logged.join('\n')).not.toContain(TOKEN)
  })
})

describe('M5 rate limits (in memory per process, M6)', () => {
  test('the 6th wrong code within 15 minutes is a 429 and never reaches the database', async () => {
    await begin()
    for (let i = 0; i < 5; i++) expect((await confirm(WRONG_CODE)).status).toBe(422)
    const sixth = await confirm(WRONG_CODE)
    expect(sixth.status).toBe(429); expect(sixth.json.error.code).toBe('RATE_LIMITED'); expect(sixth.cache).toBe('no-store')
    expect(calls('staff_mfa_confirm_v2')).toHaveLength(5)
  })
  test('while limited even the right code is refused; after 15 minutes it works', async () => {
    const start = new Date('2026-11-18T10:00:00Z'); setSystemTime(start)
    await begin()
    for (let i = 0; i < 5; i++) await confirm(WRONG_CODE)
    expect((await confirm(GOOD_CODE)).status).toBe(429)
    setSystemTime(new Date(start.getTime() + 14 * 60 * 1000 + 59_000)); expect((await confirm(GOOD_CODE)).status).toBe(429)
    setSystemTime(new Date(start.getTime() + 15 * 60 * 1000 + 1000)); expect((await confirm(GOOD_CODE)).status).toBe(201)
  })
  test('parallel guesses cannot pass the limit together', async () => {
    await begin()
    const results = await Promise.all(Array.from({ length: 12 }, () => confirm(WRONG_CODE)))
    expect(results.filter((r) => r.status === 422)).toHaveLength(5); expect(results.filter((r) => r.status === 429)).toHaveLength(7)
    expect(calls('staff_mfa_confirm_v2')).toHaveLength(5)
  })
  test('the wrong-code limit follows the token across IP addresses', async () => {
    await begin()
    for (let i = 0; i < 5; i++) await confirm(WRONG_CODE, TOKEN, `198.51.100.${i + 1}`)
    expect((await confirm(WRONG_CODE, TOKEN, '198.51.100.99')).status).toBe(429)
  })
  test('confirm is limited per IP address (20 per 15 minutes)', async () => {
    for (let i = 0; i < 20; i++) expect((await confirm(WRONG_CODE, i.toString(16).padStart(64, 'c'))).status).toBe(400)
    expect((await confirm(WRONG_CODE, 'd'.repeat(64))).status).toBe(429)
    expect((await confirm(WRONG_CODE, 'd'.repeat(64), '203.0.113.77')).status).toBe(400)
  })
  test('begin is limited per IP address (10 per 15 minutes)', async () => {
    for (let i = 0; i < 10; i++) expect((await begin(i.toString(16).padStart(64, 'e'))).status).toBe(400)
    expect((await begin('f'.repeat(64))).status).toBe(429)
  })
})

describe('nothing secret reaches the logs', () => {
  test('a full enrollment, wrong codes, a refused token and a database failure log no token, secret or code', async () => {
    await begin(); await confirm(WRONG_CODE); await confirm(GOOD_CODE); await confirm(GOOD_CODE)
    tokens.set(TOKEN, { begun: false })
    failNext = dbError('23514', `failed for ${TOKEN}`, { detail: `Failing row contains (${TOKEN}, ${SECRET}, ${GOOD_CODE})`, constraint: 'staff_mfa_secret_size', parameters: [TOKEN] })
    const crashed = await begin()
    expect(crashed.status).toBe(500); expect(JSON.stringify(crashed.json)).not.toContain(TOKEN)
    const log = logged.join('\n')
    expect(log).toContain('staff_mfa_secret_size')
    for (const secret of [TOKEN, SECRET, GOOD_CODE, WRONG_CODE, 'otpauth', 'Failing row']) expect(log).not.toContain(secret)
  })
})

describe('made-up tokens cannot reset a real token\'s wrong-code limit', () => {
  const ipFor = (i: number) => `198.18.${(i >> 8) & 255}.${i & 255}`
  const fake = (i: number) => `fake-token-${i}`
  test('10,050 refused tokens leave the 5-attempt limit intact', async () => {
    await begin()
    for (let i = 0; i < 4; i++) expect((await confirm(WRONG_CODE)).status).toBe(422)
    for (let i = 0; i < MAX_ENTRIES + 50; i++) {
      const res = await confirm(GOOD_CODE, fake(i), ipFor(i))
      if (res.status !== 400) throw new Error(`fake token ${i} returned ${res.status}`)
    }
    expect((await confirm(WRONG_CODE, TOKEN, '203.0.113.11')).status).toBe(422)
    queries.length = 0
    const blocked = await confirm(GOOD_CODE, TOKEN, '203.0.113.11')
    expect(blocked.status).toBe(429); expect(blocked.json.error.code).toBe('RATE_LIMITED'); expect(calls('staff_mfa_confirm_v2')).toEqual([])
  }, 120_000)
  test('a table full of live counters refuses new tokens with 429 and keeps every live counter', async () => {
    await begin()
    for (let i = 0; i < 4; i++) expect((await confirm(WRONG_CODE)).status).toBe(422)
    for (let i = 0; i < MAX_ENTRIES - 1; i++) expect(reserveCodeAttempt(tokenKey(fake(i)))).toBe(true)
    expect(reserveCodeAttempt(tokenKey('one-too-many'))).toBe(false)
    queries.length = 0
    const refused = await confirm(GOOD_CODE, 'one-too-many', '203.0.113.12')
    expect(refused.status).toBe(429); expect(calls('staff_mfa_confirm_v2')).toEqual([])
    expect((await confirm(WRONG_CODE, TOKEN, '203.0.113.12')).status).toBe(422)
    expect((await confirm(GOOD_CODE, TOKEN, '203.0.113.12')).status).toBe(429)
  }, 60_000)
  test('a released counter is removed, so its place can be used again', () => {
    for (let i = 0; i < MAX_ENTRIES; i++) expect(reserveCodeAttempt(tokenKey(fake(i)))).toBe(true)
    expect(reserveCodeAttempt(tokenKey('next'))).toBe(false)
    releaseCodeAttempt(tokenKey(fake(0)))
    expect(reserveCodeAttempt(tokenKey('next'))).toBe(true)
  }, 60_000)
  test('expired counters are reclaimed when the table is full', () => {
    const start = Date.now()
    setSystemTime(new Date(start))
    for (let i = 0; i < MAX_ENTRIES; i++) expect(reserveCodeAttempt(tokenKey(fake(i)))).toBe(true)
    expect(reserveCodeAttempt(tokenKey('next'))).toBe(false)
    setSystemTime(new Date(start + 15 * 60 * 1000))
    expect(reserveCodeAttempt(tokenKey('next'))).toBe(true)
  }, 60_000)
})
