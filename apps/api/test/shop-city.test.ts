// A shop's City must be a city. Sellers were entering a state name or its two-letter code ("North Carolina", "NC"),
// which then showed as "North Carolina, NC" on the booth and maker cards. The API refuses it on Open Your Shop and on
// shop settings; the forms apply the same rule so the seller is told before sending.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { US_STATES, cityLooksLikeState, STATE_NAMES_THAT_ARE_CITIES } from '@voxbazaar/shared'

const src = (p: string) => readFileSync(new URL('../../../' + p, import.meta.url), 'utf8')

describe('cityLooksLikeState', () => {
  test('every two-letter state code is refused, with no exceptions', () => {
    // A code is an abbreviation, never a city name — including LA, which is a state code and not Los Angeles.
    for (const code of Object.keys(US_STATES)) expect(cityLooksLikeState(code)).toBe(true)
    expect(cityLooksLikeState('LA')).toBe(true)
    expect(cityLooksLikeState('NY')).toBe(true)
    expect(cityLooksLikeState('TX')).toBe(true)
  })

  test('a full state name is refused unless a real city shares it', () => {
    const allowed = new Set(STATE_NAMES_THAT_ARE_CITIES)
    for (const name of Object.values(US_STATES))
      expect([name, cityLooksLikeState(name)]).toEqual([name, !allowed.has(name)])
    // Spot checks either way.
    expect(cityLooksLikeState('Texas')).toBe(true)
    expect(cityLooksLikeState('California')).toBe(true)
    expect(cityLooksLikeState('North Carolina')).toBe(true)
    expect(cityLooksLikeState('New York')).toBe(false)
    expect(cityLooksLikeState('Washington')).toBe(false)
  })

  test('every name on the allow list is accepted', () => {
    for (const name of STATE_NAMES_THAT_ARE_CITIES) expect([name, cityLooksLikeState(name)]).toEqual([name, false])
    // None of them is an abbreviation, so the allow list can never let a code through.
    for (const name of STATE_NAMES_THAT_ARE_CITIES) expect(name.length).toBeGreaterThan(2)
  })

  test('case and surrounding space do not help', () => {
    for (const value of ['nc', ' NC ', 'north carolina', 'NORTH CAROLINA', 'North   Carolina', 'tX', 'texas'])
      expect([value, cityLooksLikeState(value)]).toEqual([value, true])
    // …and do not hurt a genuine city either.
    for (const value of ['new york', 'NEW YORK', ' New   York ', 'washington'])
      expect([value, cityLooksLikeState(value)]).toEqual([value, false])
  })

  test('a real city is accepted, including cities that share a name with a state', () => {
    // These are genuine city names and must stay allowed: the rule is about the whole field, not a word in it.
    // The rule matches the whole field, not a word in it, so these genuine city names stay allowed.
    for (const value of ['Asheville', 'Durham', 'New York City', 'Kansas City', 'Oklahoma City', 'Washington Heights',
      'Indianapolis', 'Charleston', 'Nevada City', 'Wyoming Township', 'Dakota Dunes'])
      expect(cityLooksLikeState(value)).toBe(false)
  })

  test('empty input is not this rule\'s problem', () => {
    for (const value of ['', '   ', null, undefined]) expect(cityLooksLikeState(value as any)).toBe(false)
  })

  test('the DC code and the state entry\'s own wording are refused, but the city of Washington is not', () => {
    expect(cityLooksLikeState('DC')).toBe(true)
    // "Washington, DC" is how the state list spells that entry, not how someone writes their city.
    expect(cityLooksLikeState('Washington, DC')).toBe(true)
    expect(cityLooksLikeState('Washington')).toBe(false)
  })
})

describe('the API refuses it with a 422 field error', () => {
  const seller = src('apps/api/src/routes/seller.ts')

  // Open Your Shop posts to /api/seller/applications; shop settings is PUT /api/seller/shop.
  const apply = seller.slice(seller.indexOf("post('/api/seller/applications'"), seller.indexOf("get('/api/seller/dashboard'"))
  const update = seller.slice(seller.indexOf("put('/api/seller/shop'"), seller.indexOf("get('/api/seller/products'"))

  // Quick signup: the city is optional on Open Your Shop and checked, when sent, in lib/seller-signup.ts.
  const signup = src('apps/api/src/lib/seller-signup.ts')
  test('Open Your Shop validates the city when it is sent', () => {
    expect(apply).toContain('applicationDetails(ctx.body)')
    expect(signup).toContain('cityLooksLikeState')
    expect(signup).toMatch(/field: 'city'/)
  })

  test('shop settings validates the city the same way', () => {
    expect(update).toContain('cityLooksLikeState')
    expect(update).toMatch(/field: 'city'/)
  })

  test('one shared message, so both routes and both forms say the same thing', () => {
    expect(src('packages/shared/src/index.ts')).toContain('export const CITY_NOT_STATE_MESSAGE')
    // Once in each route body, and no route spells its own wording.
    expect((signup.match(/CITY_NOT_STATE_MESSAGE/g) || []).length).toBe(2)   // import + use
    expect((update.match(/CITY_NOT_STATE_MESSAGE/g) || []).length).toBe(1)
    expect(seller).not.toMatch(/message: 'Enter your city, not a state'/)
  })
})

describe('the forms apply the same rule before sending', () => {
  // Open Your Shop no longer asks for a city (quick signup); Booth settings is where it is entered.
  test('shop settings checks the city', () => {
    expect(src('apps/web/src/views/Sell.tsx')).not.toContain("input('city'")
    for (const file of ['apps/web/src/seller/Booth.tsx']) {
      expect(src(file)).toContain('cityLooksLikeState')
      expect(src(file)).toContain('CITY_NOT_STATE_MESSAGE')
    }
  })
})

describe('existing rows are left alone', () => {
  test('no migration or UPDATE is introduced for this rule', () => {
    const seller = src('apps/api/src/routes/seller.ts')
    // The rule applies to new input only; nothing rewrites stored cities.
    expect(seller).not.toMatch(/update shops set city/i)
  })

  test('the seeded fixtures already satisfy the rule', () => {
    const fixtures = src('apps/api/db/fixtures.js')
    const cities = [...fixtures.matchAll(/city: '([^']*)'/g)].map((m) => m[1])
    expect(cities.length).toBeGreaterThan(0)
    expect(cities.filter(cityLooksLikeState)).toEqual([])
  })
})
