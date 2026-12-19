// The product page showed a price with no shipping anywhere near it, and a "Meet the maker" card that was mostly
// empty. Shipping is now stated next to the price, formatted from the integer cents the API sends — the frontend
// never computes a shipping amount, it only formats what the backend already decided.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { shippingNote } from '../../src/lib/shipping.ts'

const src = (p) => readFileSync(new URL('../../src/' + p, import.meta.url), 'utf8')
const shop = (shipping) => ({ shipping })

test('a flat rate is shown as an addition to the price', () => {
  assert.equal(shippingNote({}, shop({ flatRateCents: 450 })), '+ $4.50 shipping')
  assert.equal(shippingNote({}, shop({ flatRateCents: 1200 })), '+ $12.00 shipping')
})

test('a free-shipping threshold is named', () => {
  assert.equal(shippingNote({}, shop({ flatRateCents: 450, freeOverCents: 5000 })), '+ $4.50 shipping · free over $50.00')
})

test('free shipping is said plainly, with no amount', () => {
  assert.equal(shippingNote({}, shop({ flatRateCents: 0 })), 'Free shipping')
  // The listing itself may be free-shipping even when the shop charges a flat rate.
  assert.equal(shippingNote({ freeShipping: true }, shop({ flatRateCents: 450 })), 'Free shipping')
  assert.equal(shippingNote({ freeShipping: true }, shop({ flatRateCents: 450, freeOverCents: 5000 })), 'Free shipping')
})

test('local pickup is mentioned when the shop offers it', () => {
  assert.equal(shippingNote({}, shop({ flatRateCents: 450, pickup: true })), '+ $4.50 shipping · free local pickup')
  assert.equal(shippingNote({}, shop({ flatRateCents: 0, pickup: true })), 'Free shipping · free local pickup')
})

test('nothing is claimed when the API has not said what shipping costs', () => {
  // Better to say nothing than to imply free shipping.
  for (const s of [shop({}), shop({ flatRateCents: null }), shop({ flatRateCents: undefined }), {}, { shipping: null }])
    assert.equal(shippingNote({}, s), '')
})

test('the note is formatted, never computed: only cents from the API reach it', () => {
  const lib = src('lib/shipping.ts')
  // No arithmetic on money in the display helper beyond formatting.
  assert.doesNotMatch(lib, /[*/]\s*100|\*\s*0?\.\d|[-+]\s*\w+Cents\s*[-+*/]/)
  assert.match(lib, /formatCents/)
})

test('the product page shows the note next to the price', () => {
  const product = src('views/Product.tsx')
  assert.match(product, /shippingNote\(p, shop(, lang)?\)/)
  const priceBlock = product.slice(product.indexOf('{formatCents(unit * qty)}'), product.indexOf('<ul className="m-0 mt-3 flex list-none'))
  assert.match(priceBlock, /shippingNote|shipping/, 'the note sits with the price, not only in the details list')
})

test('Meet the maker carries the tagline, up to three more items, and no empty reply line', () => {
  const product = src('views/Product.tsx')
  const card = product.slice(product.indexOf("t('product.meetMaker')"), product.indexOf('<AskMaker'))
  assert.match(card, /shop\.tagline &&/, 'the tagline shows only when there is one')
  assert.match(card, /more\.slice\(0, 3\)/, 'up to three more products from the same shop')
  // The API has no reply-time field, so the line must not exist at all.
  assert.doesNotMatch(product, /Usually replies/)
})
