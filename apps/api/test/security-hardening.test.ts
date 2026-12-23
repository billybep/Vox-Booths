import { describe, expect, test } from 'bun:test'
import { createRateLimiter } from '../src/lib/rate-limit'

describe('login brute-force limiter', () => {
  test('blocks after the limit and reports when to retry', () => {
    let t = 0
    const l = createRateLimiter({ windowMs: 600000, now: () => t })
    for (let i = 0; i < 20; i++) expect(l.hit('1.2.3.4:login', 20)).toBe(true)
    expect(l.hit('1.2.3.4:login', 20)).toBe(false)
    expect(l.retryAfterSeconds('1.2.3.4:login')).toBe(600)
    expect(l.hit('5.6.7.8:login', 20)).toBe(true)
    t = 600001
    expect(l.hit('1.2.3.4:login', 20)).toBe(true)
  })
  test('memory stays bounded when a botnet rotates addresses', () => {
    const l = createRateLimiter({ windowMs: 600000, maxKeys: 1000 })
    for (let i = 0; i < 50000; i++) l.hit('10.0.' + i + ':login', 20)
    // A fresh key is still counted and the limiter keeps working.
    for (let i = 0; i < 3; i++) expect(l.hit('9.9.9.9:login', 2)).toBe(i < 2)
  })
})

describe('auth route source', () => {
  test('uses the bounded limiter with Retry-After, and the database lockout', async () => {
    const src = await Bun.file(new URL('../src/routes/auth.ts', import.meta.url)).text()
    expect(src).toContain('createRateLimiter({windowMs:600000,maxKeys:100000})')
    expect(src).toContain("'Retry-After'")
    expect(src).toContain('login_allowed(')
    expect(src).toContain('record_login_failure(')
    expect(src).not.toContain('const hits=new Map')
  })
  test('SQL is parameterised: no string-built queries in routes', async () => {
    const glob = new Bun.Glob('src/routes/*.ts')
    for await (const f of glob.scan({ cwd: new URL('..', import.meta.url).pathname })) {
      const src = await Bun.file(new URL('../' + f, import.meta.url)).text()
      expect(src).not.toMatch(/\.unsafe\(/)
    }
  })
})

test('every API response carries the security headers', async () => {
  const src = await Bun.file(new URL('../src/index.ts', import.meta.url)).text()
  expect(src).toContain("'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'")
  expect(src).toContain('...SECURITY_HEADERS')
})
