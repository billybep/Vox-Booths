// Shop All's filter sidebar listed only the API's categories, so "Personalized Gifts" was in the top nav but not in
// the filters. Both now read one shared browse list. The sidebar also had its own scrollbar; the page scrolls instead.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { browseEntries, browseHref, browseSelection, isBrowseSelected } from '../../src/lib/browse.ts'

const src = (p) => readFileSync(new URL('../../src/' + p, import.meta.url), 'utf8')
const API_CATS = [
  { slug: 'home-living', name: 'Home & Living' },
  { slug: 'kitchen-dining', name: 'Kitchen & Dining' },
]

test('the browse list is the API categories plus Personalized Gifts, in that order', () => {
  const entries = browseEntries(API_CATS)
  assert.deepEqual(entries.map((e) => e.name), ['Home & Living', 'Kitchen & Dining', 'Personalized Gifts'])
  assert.equal(entries.at(-1).key, 'personalized')
})

test('Personalized Gifts is a tag, the others are categories', () => {
  const entries = browseEntries(API_CATS)
  assert.deepEqual(entries[0], { key: 'home-living', name: 'Home & Living', category: 'home-living', tags: [] })
  assert.deepEqual(entries.at(-1), { key: 'personalized', name: 'Personalized Gifts', category: '', tags: ['personalized'] })
})

test('it survives an empty or missing API list, still offering Personalized Gifts', () => {
  for (const input of [[], null, undefined]) {
    const entries = browseEntries(input)
    assert.deepEqual(entries.map((e) => e.key), ['personalized'])
  }
})

test('a renamed category keeps the admin name, and a slug is never shown', () => {
  const entries = browseEntries([{ slug: 'kitchen-dining', name: 'Kitchen, Dining & Bar' }, { slug: 'brand-new', name: '' }])
  assert.equal(entries[0].name, 'Kitchen, Dining & Bar')
  assert.equal(entries[1].name, 'Brand New')
  for (const e of entries) assert.doesNotMatch(e.name, /-/, e.name)
})

test('the links match what the top nav used', () => {
  const entries = browseEntries(API_CATS)
  assert.equal(browseHref(entries[0]), '/products?category=home-living')
  assert.equal(browseHref(entries.at(-1)), '/products?tags=personalized')
})

test('selecting an entry keeps unrelated filters and never sets both a category and the tag', () => {
  const entries = browseEntries(API_CATS)
  const filters = { category: '', tags: ['free-shipping', 'personalized'] }
  // A category clears the personalized tag but keeps free shipping.
  assert.deepEqual(browseSelection(entries[0], filters), { category: 'home-living', tags: ['free-shipping'] })
  // Personalized Gifts clears the category and adds the tag once.
  assert.deepEqual(browseSelection(entries.at(-1), { category: 'home-living', tags: ['free-shipping'] }),
    { category: '', tags: ['free-shipping', 'personalized'] })
  assert.deepEqual(browseSelection(entries.at(-1), filters), { category: '', tags: ['free-shipping', 'personalized'] })
  // "All categories" clears both.
  assert.deepEqual(browseSelection(null, filters), { category: '', tags: ['free-shipping'] })
})

test('the selected entry is the one the filters describe', () => {
  const entries = browseEntries(API_CATS)
  assert.equal(isBrowseSelected(entries[0], { category: 'home-living', tags: [] }), true)
  assert.equal(isBrowseSelected(entries[0], { category: 'kitchen-dining', tags: [] }), false)
  assert.equal(isBrowseSelected(entries.at(-1), { category: '', tags: ['personalized'] }), true)
  // A category wins over the tag, so only one entry is ever marked.
  assert.equal(isBrowseSelected(entries.at(-1), { category: 'home-living', tags: ['personalized'] }), false)
  assert.equal(isBrowseSelected(null, { category: '', tags: [] }), true)
  assert.equal(isBrowseSelected(null, { category: '', tags: ['personalized'] }), false)
  // Exactly one entry (or "All categories") is selected for any filter state.
  for (const filters of [{ category: '', tags: [] }, { category: 'home-living', tags: [] }, { category: '', tags: ['personalized'] }]) {
    const marked = [null, ...entries].filter((e) => isBrowseSelected(e, filters))
    assert.equal(marked.length, 1, JSON.stringify(filters))
  }
})

test('the top nav and the Shop All sidebar both render the shared list', () => {
  for (const file of ['components/Layout.tsx', 'views/Products.tsx']) assert.match(src(file), /browseEntries\(/, file)
  // The sidebar no longer maps the raw API list for its Category group.
  assert.doesNotMatch(src('views/Products.tsx'), /\{ slug: '', name: 'All categories' \}, \.\.\.categories/)
})

test('the filter sidebar has no scrollbar of its own; the page scrolls', () => {
  const products = src('views/Products.tsx')
  const aside = products.slice(products.indexOf('<aside aria-label='), products.indexOf('</aside>'))
  assert.match(aside, /sticky/, 'it stays in view')
  assert.doesNotMatch(aside, /overflow-y-auto/, 'no separate scroll area')
  assert.doesNotMatch(aside, /max-h-\[calc\(100vh/, 'no viewport height cap')
})
