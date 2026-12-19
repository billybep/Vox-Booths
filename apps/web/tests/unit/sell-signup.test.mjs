// Open Your Shop is a quick signup (WP3): shop name, your name, email and password, then submit. What the seller makes,
// their city and their state are added later in Booth settings. POST /api/seller/applications treats category, city
// and state as optional (apps/api/src/lib/seller-signup.ts), so older clients that still send them keep working.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const src = (p) => readFileSync(new URL('../../src/' + p, import.meta.url), 'utf8')

test('one step: shop name and the account, nothing about location or category', () => {
  const sell = src('views/Sell.tsx')
  for (const f of ["input('shopName'", "input('fullName'", "input('email'", "input('password'"]) assert.match(sell, new RegExp(f.replace(/[()]/g, '\\$&')), f)
  assert.doesNotMatch(sell, /input\('city'|What do you make|US_STATES/)
  assert.doesNotMatch(sell, /Step \{step\} of 2|setStep/)
  assert.equal(existsSync(new URL('../../src/lib/sellSteps.ts', import.meta.url)), false, 'the two-step helper is gone')
  assert.equal((sell.match(/api\.seller\.apply\(/g) || []).length, 1)
  assert.match(sell, /Booth settings/)
})

test('the API keeps the extra fields optional and blocks approval without a location', () => {
  const api = readFileSync(new URL('../../../api/src/lib/seller-signup.ts', import.meta.url), 'utf8')
  assert.match(api, /LOCATION_REQUIRED/)
  assert.match(readFileSync(new URL('../../../api/src/routes/admin.ts', import.meta.url), 'utf8'), /status === 'approved'[^\n]*locationMissing\(s\)/)
})

test('Starter is the plan to open with; Premium Booth is named from the shared plan table, with no waitlist or unbuilt tiers', () => {
  const sell = src('views/Sell.tsx')
  assert.doesNotMatch(sell, /Planned, not available yet|coming soon|waitlist/i)
  assert.doesNotMatch(sell, /\$9\.99|\$19\.99|Growth Booth/)
  assert.match(sell, /SELLER_PLANS\.premium\.priceCents/)
  assert.match(sell, /My Shop Dashboard › Plan/)
})

test('the official UI term is kept', () => {
  // The page's wording lives in the dictionary (src/i18n/en.ts); the official terms must be there and in the page.
  const sell = src('views/Sell.tsx') + src('i18n/en.ts')
  assert.match(sell, /'nav\.openShop': 'Open Your Shop'/)
  assert.match(src('views/Sell.tsx'), /t\('nav\.openShop'\)/)
  for (const banned of ['Vendor Studio', 'Admin Dashboard', 'Create Bazaar Booth', 'Vendor Orders']) assert.doesNotMatch(sell, new RegExp(banned), banned)
})
