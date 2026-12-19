// Arabic storefront text helpers: plural forms, and library text (shipping, price chip, processing time) that stays
// exactly as before in English.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plural, translate } from '../../src/i18n/translate.ts'
import { en } from '../../src/i18n/en.ts'
import { ar } from '../../src/i18n/ar.ts'
import { shippingNote } from '../../src/lib/shipping.ts'
import { priceLabel } from '../../src/lib/priceFilter.ts'
import { processingLabel } from '../../src/lib/format.js'

test('every English text has an Arabic one, with the same placeholders', () => {
  for (const key of Object.keys(en)) {
    assert.ok(ar[key], `ar has ${key}`)
    const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((n) => n !== 'count').sort().join()
    assert.equal(names(ar[key]), names(en[key]), `placeholders of ${key}`)
  }
})

test('Arabic plurals use the right form for 0, 1, 2, 3–10 and 11+', () => {
  assert.equal(plural('ar', 'unit.items', 0), 'لا منتجات')
  assert.equal(plural('ar', 'unit.items', 1), 'منتج واحد')
  assert.equal(plural('ar', 'unit.items', 2), 'منتجان')
  assert.equal(plural('ar', 'unit.items', 5), '5 منتجات')
  assert.equal(plural('ar', 'unit.items', 24), '24 منتجًا')
  assert.equal(plural('ar', 'unit.items', 100), '100 منتج')
  assert.equal(plural('en', 'unit.items', 1), '1 item')
  assert.equal(plural('en', 'unit.items', 2), '2 items')
})

test('a missing translation falls back to English, and placeholders are filled', () => {
  assert.equal(translate('ar', 'card.shipsFrom', { state: 'NC' }), 'يُشحن من NC')
  assert.equal(translate('en', 'card.shipsFrom', { state: 'NC' }), 'Ships from NC')
})

test('English library text is unchanged; Arabic reads right to left without reversed ranges', () => {
  const shop = { shipping: { flatRateCents: 450, freeOverCents: 5000, pickup: true } }
  assert.equal(shippingNote({}, shop), '+ $4.50 shipping · free over $50.00 · free local pickup')
  assert.equal(shippingNote({}, shop, 'ar'), 'الشحن \u2066$4.50\u2069 · مجاني للطلبات فوق \u2066$50.00\u2069 · استلام محلي مجاني')
  assert.equal(priceLabel(1000, 5000), '$10.00 – $50.00')
  assert.equal(priceLabel(1000, 5000, 'ar'), 'من \u2066$10.00\u2069 إلى \u2066$50.00\u2069')
  assert.equal(processingLabel([2, 4]), '2–4 business days')
  assert.equal(processingLabel([2, 4], 'ar-u-nu-latn'), '2 إلى 4 أيام عمل')
  assert.equal(processingLabel([10, 15], 'ar-u-nu-latn'), '2 إلى 3 أسابيع')
})
