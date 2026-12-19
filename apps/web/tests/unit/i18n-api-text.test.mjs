// Arabic wording for English text that reaches buyer pages from the API or shared helpers (src/i18n/apiText.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { API_TEXT_AR, apiText, localizeError } from '../../src/i18n/apiText.ts'
import { CHECKOUT_ERRORS, CHECKOUT_RESUME_ERRORS } from '../../src/lib/apiErrors.ts'
import { describeError, CLIENT_FALLBACK_MESSAGE } from '../../src/lib/errorDisplay.ts'

test('English text is returned exactly as given', () => {
  for (const text of Object.keys(API_TEXT_AR)) assert.equal(apiText('en', text), text)
  assert.equal(apiText('en', 'Only 2 left.'), 'Only 2 left.')
})

test('every checkout message a buyer can see has Arabic wording', () => {
  for (const text of new Set([...Object.values(CHECKOUT_ERRORS), ...Object.values(CHECKOUT_RESUME_ERRORS)])) {
    assert.ok(API_TEXT_AR[text], `Arabic for: ${text}`)
  }
})

test('error cards: every title and message describeError can produce has Arabic wording', () => {
  for (const error of [{ status: 500 }, { code: 'NETWORK_ERROR' }, { status: 404 }, { status: 403 }, { message: CLIENT_FALLBACK_MESSAGE }]) {
    const view = describeError(error, undefined, '/products')
    assert.notEqual(apiText('ar', view.title), view.title, view.title)
    assert.notEqual(apiText('ar', view.message), view.message, view.message)
  }
})

test('the API’s fixed quote, auth and checkout field messages have Arabic wording', () => {
  const api = (path) => readFileSync(new URL('../../../api/src/' + path, import.meta.url), 'utf8')
  const fixed = (src) => [...src.matchAll(/message: ?'([^'$]+)'/g), ...src.matchAll(/,'[A-Z_]+','([^'$]+)'\)/g)].map((m) => m[1])
  const quote = fixed(api('lib/quote.ts'))
  assert.ok(quote.length >= 4)
  for (const text of quote) assert.ok(API_TEXT_AR[text], `Arabic for quote message: ${text}`)
  for (const text of fixed(api('routes/auth.ts')).filter((t) => !/^(No session|Session expired)$/.test(t))) assert.ok(API_TEXT_AR[text], `Arabic for auth message: ${text}`)
})

test('messages with a value keep the value', () => {
  assert.equal(apiText('ar', 'Only 3 left.'), 'بقي 3 فقط.')
  assert.equal(apiText('ar', '“Blue Mug” just sold out.'), 'نفدت كمية «\u2068Blue Mug\u2069» للتو.')
  assert.equal(apiText('ar', 'Something only the server knows.'), 'Something only the server knows.')
})

test('localizeError keeps status, code and fields, and translates only the words', () => {
  const error = { status: 422, code: 'VALIDATION_ERROR', message: 'Please check the highlighted fields.', details: [{ field: 'zip', message: 'Enter a valid ZIP code' }] }
  const ar = localizeError('ar', error)
  assert.equal(ar.status, 422)
  assert.equal(ar.code, 'VALIDATION_ERROR')
  assert.equal(ar.details[0].field, 'zip')
  assert.equal(ar.details[0].message, 'أدخل رمزًا بريديًا صالحًا')
  assert.equal(localizeError('en', error), error)
})
