import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// Imported only in the child process. Synthetic data; the "database" is a fake that throws on demand.
const config: any = {}
let failWith: unknown = null
const sql: any = (strings: TemplateStringsArray, ..._values: any[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || /^[a-z_.]+ = /.test(text) || text.includes("p.status = 'published'")) return { fragment: text }
  if (/^select 1 from users where email ?=/.test(text)) return Promise.resolve([])
  if (failWith) return Promise.reject(failWith)
  throw new Error(`Unexpected fixture SQL: ${text}`)
}
// Sign-up inserts inside a transaction since #64; the callback runs against the same fixture, so the insert fails in it.
sql.begin = async (fn: (tx: any) => unknown) => fn(sql)
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }
const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in this suite') })
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_fixture`, audit: mock(async () => {}), getSettings: async () => ({ platformFeeRate: 0.05 }), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/services', () => ({
  stripe: forbiddenExternal, stripeEnabled: () => false, sendMail: mock(async () => {}), mailLayout: (_t: string, body: string) => body,
  storeFile: forbiddenExternal, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')
const { unhandledErrorRecord } = await import('../src/lib/error-log')

// Synthetic secrets that must never reach a log line.
const FAKE_HASH = '$argon2id$v=19$m=65536,t=2,p=1$ZmFrZXNhbHQ$ZmFrZWRpZ2VzdA'
const FAKE_ADDRESS = '12 Hidden Lane, Richmond VA 23219'
const FAKE_EMAIL = 'jane.fixture@example.test'
const failingInsert = () => Object.assign(new Error('new row for relation "users" violates check constraint "users_password_hash_format"'), {
  name: 'PostgresError', errno: '23514', code: 'ERR_POSTGRES_SERVER_ERROR', severity: 'ERROR', routine: 'ExecConstraints',
  constraint: 'users_password_hash_format', table: 'users',
  detail: `Failing row contains (usr_fixture, ${FAKE_EMAIL}, ${FAKE_HASH}, Jane Fixture, ${FAKE_ADDRESS}).`,
  query: 'insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4) returning *', parameters: ['usr_fixture', FAKE_EMAIL, FAKE_HASH, 'Jane Fixture'],
})

const logged: string[] = []
const originalError = console.error
beforeEach(() => {
  for (const k of Object.keys(config)) delete config[k]
  Object.assign(config, { jwtSecret: 'error-log-unit-tests-only', accessTtlSec: 900, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test', cookieSameSite: 'Lax', cookieSecure: false, nodeEnv: 'test' })
  failWith = null; logged.length = 0
  console.error = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.message} ${a.stack} ${JSON.stringify(a)}` : JSON.stringify(a))).join(' ')) }
})
afterEach(() => { console.error = originalError })

async function call(method: string, path: string, body?: unknown) {
  const res = await handle(new Request('http://api.test' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }))
  return { status: res.status, json: await res.json() as any }
}

describe('shared database-error mapping in the global handler and sign-up', () => {
  test.each([['57014', 'canceling statement due to statement timeout'], ['55P03', 'canceling statement due to lock timeout']])('%s is a 503 SERVICE_UNAVAILABLE with a generic message, logged redacted', async (state, message) => {
    failWith = Object.assign(new Error(`${message} for ${FAKE_EMAIL}`), { errno: state, severity: 'ERROR' })
    const res = await call('GET', '/api/categories')
    expect(res.status).toBe(503)
    expect(res.json).toEqual({ error: { code: 'SERVICE_UNAVAILABLE', message: 'The service is busy right now. Please try again in a moment.' } })
    expect(JSON.parse(logged[0])).toEqual({ event: 'unhandled_database_error', method: 'GET', path: '/api/categories', sqlState: state, code: null, constraint: null })
    expect(logged[0]).not.toContain(FAKE_EMAIL); expect(logged[0]).not.toContain('timeout')
  })
  test('sign-up: the 0013 account-row rule is a 422 VALIDATION_ERROR that never echoes the rule or the row', async () => {
    failWith = Object.assign(new Error('VBX_INVALID: account row rejected (users_email_normalized)'), { errno: '22023' })
    const res = await call('POST', '/api/auth/register', { fullName: 'Jane Fixture', email: FAKE_EMAIL, password: 'Fixture2026' })
    expect(res.status).toBe(422)
    expect(res.json).toEqual({ error: { code: 'VALIDATION_ERROR', message: 'Some account details could not be saved. Check them and try again.' } })
    const all = JSON.stringify(res.json) + logged.join('\n')
    for (const leak of ['users_email_normalized', 'account row rejected', FAKE_EMAIL, 'argon2id']) expect(all).not.toContain(leak)
  })
  test('sign-up: a statement timeout is a 503 SERVICE_UNAVAILABLE', async () => {
    failWith = Object.assign(new Error('canceling statement due to statement timeout'), { errno: '57014' })
    const res = await call('POST', '/api/auth/register', { fullName: 'Jane Fixture', email: FAKE_EMAIL, password: 'Fixture2026' })
    expect(res.status).toBe(503); expect(res.json.error.code).toBe('SERVICE_UNAVAILABLE')
  })
})

describe('unhandled errors are logged without user data', () => {
  test('a failing insert: the row, hash, address, email, message and query never reach the log', async () => {
    failWith = failingInsert()
    const res = await call('POST', '/api/auth/register', { fullName: 'Jane Fixture', email: FAKE_EMAIL, password: 'Fixture2026' })
    // Sign-up maps database errors to 503 AUTH_UNAVAILABLE and logs only the SQLSTATE (the #64 contract).
    expect(res.status).toBe(503)
    expect(res.json).toEqual({ error: { code: 'AUTH_UNAVAILABLE', message: 'Authentication is temporarily unavailable. Please try again.' } })
    expect(logged).toHaveLength(1)
    expect(JSON.parse(logged[0])).toEqual({ event: 'auth_database_error', sqlState: '23514' })
    for (const leak of ['argon2id', 'ZmFrZWRpZ2VzdA', 'Hidden Lane', '23219', FAKE_EMAIL, 'Failing row', 'violates', 'insert into', 'parameters', 'detail']) expect(logged[0]).not.toContain(leak)
  })
  test('a normal Error keeps a useful line: method, path, error name and stack frames, but not the message', async () => {
    failWith = new Error(`category lookup failed for ${FAKE_EMAIL}`)
    const res = await call('GET', '/api/categories')
    expect(res.status).toBe(500)
    const record = JSON.parse(logged[0])
    expect(record).toMatchObject({ event: 'unhandled_error', method: 'GET', path: '/api/categories', name: 'Error' })
    expect(record.stack.length).toBeGreaterThan(0)
    for (const frame of record.stack) expect(frame).toStartWith('at ')
    expect(logged[0]).not.toContain(FAKE_EMAIL); expect(logged[0]).not.toContain('category lookup failed')
  })
  test('a database-function error logs its VBX_ code, never its message', () => {
    const record = unhandledErrorRecord('PATCH', '/api/x', Object.assign(new Error(`VBX_FORBIDDEN: shop shp_1 is not owned by ${FAKE_EMAIL}`), { errno: '42501' }))
    expect(record).toEqual({ event: 'unhandled_database_error', method: 'PATCH', path: '/api/x', sqlState: '42501', code: 'VBX_FORBIDDEN', constraint: null })
    expect(JSON.stringify(record)).not.toContain(FAKE_EMAIL)
  })
  test('a Node system error code (EPIPE) is not mistaken for a SQLSTATE', () => {
    const record = unhandledErrorRecord('GET', '/api/x', Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32 }))
    expect(record.event).toBe('unhandled_error'); expect(record.name).toBe('Error')
  })
  test('a multi-line message (newline, then an email and an address) never reaches the log', async () => {
    failWith = new Error(`category lookup failed\ncustomer ${FAKE_EMAIL}\nship to ${FAKE_ADDRESS}`)
    const res = await call('GET', '/api/categories')
    expect(res.status).toBe(500)
    const record = JSON.parse(logged[0])
    expect(record.stack.length).toBeGreaterThan(0)
    for (const frame of record.stack) expect(frame).toMatch(/^at .*(?::\d+:\d+\)?|\(native\)|<anonymous>\)?)$/)
    for (const leak of [FAKE_EMAIL, 'Hidden Lane', '23219', 'customer', 'ship to', 'category lookup failed']) expect(logged[0]).not.toContain(leak)
  })
  test('a message line that merely starts with "at " is not mistaken for a stack frame', () => {
    const error = new Error('x'); error.stack = `Error: lookup failed\n    at ${FAKE_ADDRESS}\n    at ${FAKE_EMAIL}\n    at handler (/app/src/routes/catalog.ts:14:21)\n    at processTicksAndRejections (native)`
    expect(unhandledErrorRecord('GET', '/x', error).stack).toEqual(['at handler (/app/src/routes/catalog.ts:14:21)', 'at processTicksAndRejections (native)'])
  })
  test('a stack without any frame logs no stack at all', () => {
    const error = new Error('x'); error.stack = `Error: lookup failed\ncustomer ${FAKE_EMAIL}\nship to ${FAKE_ADDRESS}`
    const record = unhandledErrorRecord('GET', '/x', error)
    expect(record.stack).toEqual([]); expect(JSON.stringify(record)).not.toContain(FAKE_EMAIL); expect(JSON.stringify(record)).not.toContain('Hidden Lane')
  })
  test('a non-Error throw logs only its type; an unsafe error name is replaced', () => {
    expect(unhandledErrorRecord('GET', '/x', `token ${FAKE_HASH}`)).toEqual({ event: 'unhandled_error', method: 'GET', path: '/x', name: 'non-error string', stack: [] })
    const odd = new Error('x'); odd.name = `Oops ${FAKE_EMAIL}`
    expect(unhandledErrorRecord('GET', '/x', odd).name).toBe('Error')
  })
  test('index.ts no longer passes a raw error object to console', () => {
    const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/console\.(error|log|warn)\([^)]*\be\)/)
    expect(source).toContain('logUnhandledError(req.method, url.pathname, e)')
  })
})
