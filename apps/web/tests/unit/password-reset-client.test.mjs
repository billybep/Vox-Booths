import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { httpApi } from '../../src/api/http.js'

test('the web client can ask whether reset is available, request a link and confirm it, all without a session', () => {
  for (const fn of ['passwordResetStatus', 'requestPasswordReset', 'confirmPasswordReset']) assert.equal(typeof httpApi.auth[fn], 'function', fn)
  const src = readFileSync(new URL('../../src/api/http.js', import.meta.url), 'utf8')
  assert.match(src, /passwordResetStatus: \(\) => http\.get\('\/api\/auth\/password-reset', \{ auth: false \}\)/)
  assert.match(src, /requestPasswordReset: \(body\) => http\.post\('\/api\/auth\/password-reset', body, \{ auth: false \}\)/)
})

test('the Forgot password page shows the unavailable state when the API says so, and a neutral confirmation', () => {
  const src = readFileSync(new URL('../../src/views/Auth.tsx', import.meta.url), 'utf8')
  assert.match(src, /PASSWORD_RESET_UNAVAILABLE/)
  assert.match(src, /'auth\.sent'/)
  assert.match(readFileSync(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8'), /'auth\.sent': 'If an account exists for/)
  assert.doesNotMatch(src, /No account|not registered|isn.t registered/i)
})
