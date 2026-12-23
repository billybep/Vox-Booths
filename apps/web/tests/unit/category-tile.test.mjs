// A category with no image showed the generic gray photo placeholder, which reads as a broken tile on the Home
// "Shop by category" row. Those tiles now get a styled fallback on the brand tokens, with the category's own name.
// Products keep the shared placeholder: a missing product photo is a missing photo, not a design element.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = (p) => readFileSync(new URL('../../src/' + p, import.meta.url), 'utf8')
const cards = () => src('components/Cards.tsx')

test('there is one category tile image component, and Home\'s round category row never shows a bare gray box', () => {
  assert.match(cards(), /export function CategoryTileImage/)
  // The editorial homepage (docs/DESIGN_BRIEF.md) shows categories as round images in CategoryCircles.
  assert.match(src('views/Home.tsx'), /<CategoryCircles categories=\{categories\.data\} personalizedImage=\{siteImage\(images, 'home\.catPersonalized'\)\.src\} \/>/)
  const circles = src('home/CategoryCircles.tsx')
  // Admin photo first, then the newest listing photo in that entry, then the styled fallback.
  assert.match(circles, /<Media src=\{e\.image \|\| photos\.data\?\.\[e\.key\] \|\| null\}[^>]*fallback=\{/, 'a category without a photo gets a styled fallback')
  assert.match(circles, /\{e\.name\}/, 'every tile is named')
  assert.match(circles, /browseEntries\(categories\)/, 'the same entries as the category bar, Personalized Gifts included')
  assert.doesNotMatch(circles, /bg-gray|#(?:ccc|ddd|eee)\b/i)
})

test('the fallback is built from brand tokens and names the category', () => {
  const component = cards().slice(cards().indexOf('export function CategoryTileImage'))
  const body = component.slice(0, component.indexOf('\n}'))
  assert.match(body, /fallback=/, 'it passes a fallback rather than letting the gray placeholder through')
  assert.match(body, /\{name\}/, 'the category name is shown')
  // Brand tokens, not an ad-hoc gray.
  assert.match(body, /bg-vb-wash/)
  assert.doesNotMatch(body, /bg-gray|#(?:ccc|ddd|eee)/i)
})

test('the shared product placeholder is untouched', () => {
  // Media's own default stays the icon-only placeholder for products with no photo.
  assert.match(cards(), /vb-photo-fallback/)
  const productCard = cards().slice(cards().indexOf('export function ProductCard'))
  assert.doesNotMatch(productCard.slice(0, productCard.indexOf('\n}')), /CategoryTileImage/)
})

test('no product is hidden for want of a photo', () => {
  // The listing query filters on status only; nothing excludes a product because images is empty.
  const catalog = src('../../api/src/routes/catalog.ts')
  assert.doesNotMatch(catalog, /images\s*(?:<>|!=|=)\s*'\{\}'|array_length\(p\.images/)
  assert.doesNotMatch(catalog, /cardinality\(p\.images\)/)
})
