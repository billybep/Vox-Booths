// Empty states (Step 5): one EmptyState pattern with a clear call to action using the official UI terms.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = (p) => readFileSync(new URL('../../src/' + p, import.meta.url), 'utf8')

test('EMPTY_CTA uses the official UI terms', () => {
  const ui = src('components/ui.tsx')
  for (const t of ["shopAll: { label: 'Shop All', href: '/products' }", "openYourShop: { label: 'Open Your Shop', href: '/sell' }"]) assert(ui.includes(t), t)
  for (const banned of ['Vendor Studio', 'Admin Dashboard', 'Create Bazaar Booth', 'Vendor Orders']) assert(!ui.includes(banned), banned)
})
test('bag and checkout share one empty bag view with Shop All', () => {
  assert.match(src('views/Cart.tsx'), /<EmptyState icon=\{ShoppingBag\} title=\{t\('cart\.empty'\)\} body=\{t\('cart\.emptyBody'\)\} cta=\{EMPTY_CTA\.shopAll\} \/>/)
  assert.match(src('i18n/en.ts'), /'cart\.empty': 'Your bag is empty'/)
  assert.match(src('views/Checkout.tsx'), /if \(!cart\.items\.length\) return <div className="vb-container vb-page"><EmptyBag \/><\/div>/)
})
test('no orders yet: buyers get Shop All, sellers get the dashboard Products page', () => {
  assert.match(src('views/Account.tsx'), /title=\{t\('acct\.noOrders'\)\}[^>]*cta=\{EMPTY_CTA\.shopAll\}/)
  assert.match(src('i18n/en.ts'), /'acct\.noOrders': 'No orders yet'/)
  for (const f of ['seller/Overview.tsx', 'seller/Orders.tsx']) assert.match(src(f), /title="No orders yet" body="[^"]*Your Booth[^"]*" cta=\{EMPTY_CTA\.dashboardProducts\}/, f)
  assert.match(src('components/ui.tsx'), /dashboardProducts: \{ label: 'Go to Products', href: '\/studio\/products' \}/)
})
// The homepage no longer has a Shop Local Makers block (PR #127, approved section order); the state picker and its
// empty state live on the Shop Local Makers page only.
test('no makers in a state: state name, Open Your Shop and Shop All, on Shop Local Makers', () => {
  const shop = src('views/Shop.tsx')
  assert.match(shop, /title=\{t\('local\.noneTitle', \{ state: STATES\[state\] \|\| state \}\)\}/)
  assert.match(src('i18n/en.ts'), /'local\.noneTitle': 'No makers in \{state\} yet'/)
  assert.match(shop, /cta=\{EMPTY_CTA\.openYourShop\} secondary=\{EMPTY_CTA\.shopAll\}/)
  assert.match(shop, /<NoLocalMakers state=\{state\} \/>/)
  assert.doesNotMatch(src('views/Home.tsx'), /Are you one\?/)
})
test('Virginia, the pilot state, talks about the Northern Virginia pilot instead of "No makers in Virginia yet"', () => {
  // Live-site review (Dec 2): the homepage and Sell page promise a Northern Virginia pilot while the local section said
  // "No makers in Virginia yet". The pilot state gets its own message, linked to the Founding Makers offer.
  const shop = src('views/Shop.tsx')
  assert.match(shop, /export const PILOT_STATE = 'VA'/)
  assert.match(shop, /if \(state === PILOT_STATE\) return <EmptyState[^>]*title=\{t\('local\.pilotTitle'\)\}/)
  assert.match(src('i18n/en.ts'), /'local\.pilotTitle': 'Our pilot starts in Northern Virginia'/)
  assert.match(shop, /cta=\{\{ \.\.\.EMPTY_CTA\.openYourShop, href: '\/sell#founding' \}\}/)
  assert.match(src('views/Sell.tsx'), /id="founding"/)
})
test('Marketplace Admin Sellers and Listings say so when there is nothing at all yet', () => {
  assert.match(src('admin/Sellers.tsx'), /\{!list\.length \? <EmptyState compact className="mt-3" icon=\{Store\} title="No sellers yet"/)
  assert.match(src('admin/Listings.tsx'), /\{!list\.length \? <EmptyState compact className="mt-3" icon=\{Package\} title="No listings yet"/)
})
