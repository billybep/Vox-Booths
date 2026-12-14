// Booth profile completeness (WP4): the API lists the empty fields; the web only words them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { missingBoothText } from '../../src/lib/booth-profile.ts'

test('one, two and more missing fields read as a sentence fragment', () => {
  assert.equal(missingBoothText(['story']), 'About the Maker story')
  assert.equal(missingBoothText(['tagline', 'story']), 'tagline and About the Maker story')
  assert.equal(missingBoothText(['logo', 'cover', 'tagline', 'story']), 'logo, cover photo, tagline and About the Maker story')
})

test('nothing missing, unknown keys or an older API without the field give an empty string', () => {
  for (const v of [[], undefined, null, 'tagline', ['nickname']]) assert.equal(missingBoothText(v), '')
})
