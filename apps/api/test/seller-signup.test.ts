import { describe, expect, test } from 'bun:test'
import { applicationDetails, locationMissing } from '../src/lib/seller-signup'
import { boothProfileMissing, onboardingChecklist } from '../src/lib/seller-onboarding'

describe('quick Open Your Shop', () => {
  test('category, city and state are optional and stored as empty text', () => {
    expect(applicationDetails({ shopName: 'Anna' })).toEqual({ category: '', city: '', state: '', details: [] })
    expect(applicationDetails({ category: '', city: '  ', state: '' }).details).toEqual([])
  })
  test('older clients that send them keep working; values are trimmed', () => {
    expect(applicationDetails({ category: ' Home & living ', city: ' Annapolis ', state: 'MD' })).toEqual({ category: 'Home & living', city: 'Annapolis', state: 'MD', details: [] })
  })
  test('present values are still validated', () => {
    expect(applicationDetails({ state: 'ZZ' }).details.map((d) => d.field)).toEqual(['state'])
    expect(applicationDetails({ city: 'VA' }).details.map((d) => d.field)).toEqual(['city'])
    expect(applicationDetails({ city: 5, state: 7, category: {} }).details.map((d) => d.field).sort()).toEqual(['category', 'city', 'state'])
  })
  test('a location needs a city and a US state', () => {
    expect(locationMissing({ city: '', state: '' })).toBe(true)
    expect(locationMissing({ city: 'Richmond', state: '' })).toBe(true)
    expect(locationMissing({ city: ' ', state: 'VA' })).toBe(true)
    expect(locationMissing({ city: 'Richmond', state: 'VA' })).toBe(false)
  })
  test('the booth step lists the missing location only for shop rows that carry one', () => {
    const full = { logo: 'l', cover: 'c', tagline: 't', story: 's' }
    expect(boothProfileMissing(full)).toEqual([])
    expect(boothProfileMissing({ ...full, city: 'Richmond', state: 'VA' })).toEqual([])
    expect(boothProfileMissing({ ...full, city: '', state: '' })).toEqual(['location'])
    const c = onboardingChecklist({ shop: { ...full, city: '', state: '' }, verificationStatus: null, payoutStatus: null, publishedPhotoCounts: [], storeHoursWindows: 0, hasBooth: false, bazaarDayOpen: false })
    expect(c.steps[0]).toEqual({ key: 'booth', done: false, missing: ['location'] })
  })
})
