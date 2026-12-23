// The maker card's meta line. On Home it used to read "Kitchen & dining · items", because /api/home did not carry
// the item count and the card printed `undefined` into the sentence. The count is now omitted unless there is one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { shopMetaLine } from '@voxbazaar/shared'

const src = (p) => readFileSync(new URL('../../../../' + p, import.meta.url), 'utf8')

test('a maker with items shows the count, singular or plural', () => {
  assert.equal(shopMetaLine({ category: 'Ceramics', productCount: 12 }), 'Ceramics · 12 items')
  assert.equal(shopMetaLine({ category: 'Ceramics', productCount: 1 }), 'Ceramics · 1 item')
})

test('no count is printed when the maker has none, or when the API did not send one', () => {
  // The live-site bug: `undefined` reached the sentence and left a dangling "· items".
  assert.equal(shopMetaLine({ category: 'Ceramics', productCount: undefined }), 'Ceramics')
  assert.equal(shopMetaLine({ category: 'Ceramics', productCount: 0 }), 'Ceramics')
  assert.equal(shopMetaLine({ category: 'Ceramics' }), 'Ceramics')
  for (const line of [shopMetaLine({ category: 'Ceramics' }), shopMetaLine({ category: 'Ceramics', productCount: 0 })]) {
    assert.doesNotMatch(line, /undefined|NaN/)
    assert.doesNotMatch(line, /·\s*items?\s*$/)
  }
})

test('local pickup is appended, and the line never starts or ends with a separator', () => {
  assert.equal(shopMetaLine({ category: 'Ceramics', productCount: 3, shipping: { pickup: true } }), 'Ceramics · 3 items · Local pickup')
  assert.equal(shopMetaLine({ productCount: 0, shipping: { pickup: true } }), 'Local pickup')
  assert.equal(shopMetaLine({}), '')
  for (const shop of [{}, { category: 'Ceramics' }, { productCount: 2 }, { shipping: { pickup: true } }])
    assert.doesNotMatch(shopMetaLine(shop), /^\s*·|·\s*$/)
})

test('the maker card renders the shared meta line instead of assembling it inline', () => {
  const cards = src('apps/web/src/components/Cards.tsx')
  assert.match(cards, /shopMetaLine\(shop[,)]/)
  // The old inline sentence, which could print `undefined`, is gone.
  assert.doesNotMatch(cards, /\{shop\.productCount\}/)
  assert.doesNotMatch(cards, /productCount === 1 \? 'item' : 'items'/)
})

test('/api/home carries the same item count as the /makers page', () => {
  // /api/shops (the /makers page) already selected it; both featured-shop queries of /api/home must too, or the
  // card has no number to show.
  const catalog = src('apps/api/src/routes/catalog.ts')
  // One shared SQL fragment, so the two pages cannot drift apart.
  assert.match(src('apps/api/src/lib/catalog.ts'), /export const SHOP_PRODUCT_COUNT = [\s\S]*?as product_count`/)
  const shops = catalog.slice(catalog.indexOf("r.get('/api/shops'"), catalog.indexOf("r.get('/api/shops/:slug'"))
  assert.match(shops, /SHOP_PRODUCT_COUNT\(\)/, 'the /makers page query selects the count')
  const home = catalog.slice(catalog.indexOf("r.get('/api/home'"))
  const counts = home.match(/SHOP_PRODUCT_COUNT\(\)/g) || []
  assert.equal(counts.length, 3, 'the configured, the fallback and the scheduled featured-shop queries all select the count')
})
