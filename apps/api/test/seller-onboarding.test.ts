import { describe, expect, test } from 'bun:test'
import { boothProfileMissing, buyerCounts, onboardingChecklist, type OnboardingInput } from '../src/lib/seller-onboarding'

const empty: OnboardingInput = { shop: { logo: '', cover: '', tagline: '', story: '' }, verificationStatus: 'not_started', payoutStatus: 'not_connected',
  publishedPhotoCounts: [], storeHoursWindows: 0, hasBooth: false, bazaarDayOpen: true }

describe('onboardingChecklist', () => {
  test('a new shop has six steps, none done, and starts with the booth', () => {
    const c = onboardingChecklist(empty)
    expect(c.steps.map((s) => s.key)).toEqual(['booth', 'verification', 'payouts', 'product', 'storeHours', 'bazaarDay'])
    expect([c.done, c.total, c.next]).toEqual([0, 6, 'booth'])
  })
  test('the booth step needs a logo, a cover photo, a tagline and an About the Maker story', () => {
    const blankTagline = onboardingChecklist({ ...empty, shop: { logo: '/l.png', cover: '/c.png', tagline: '  ', story: 'I throw every mug by hand.' } }).steps[0]!
    expect([blankTagline.done, blankTagline.missing]).toEqual([false, ['tagline']])
    const noStory = onboardingChecklist({ ...empty, shop: { logo: '/l.png', cover: '/c.png', tagline: 'Hand-thrown mugs', story: null } }).steps[0]!
    expect([noStory.done, noStory.missing]).toEqual([false, ['story']])
    const full = onboardingChecklist({ ...empty, shop: { logo: '/l.png', cover: '/c.png', tagline: 'Hand-thrown mugs', story: 'I throw every mug by hand.' } }).steps[0]!
    expect([full.done, full.missing]).toEqual([true, []])
  })
  test('only the booth step carries missing fields', () => {
    expect(onboardingChecklist(empty).steps[0]!.missing).toEqual(['logo', 'cover', 'tagline', 'story'])
    expect(onboardingChecklist(empty).steps.slice(1).every((s) => !('missing' in s))).toBe(true)
  })
  test('a submitted verification counts; payouts must be active', () => {
    const c = onboardingChecklist({ ...empty, verificationStatus: 'submitted', payoutStatus: 'onboarding' })
    expect(c.steps.find((s) => s.key === 'verification')!.done).toBe(true)
    expect(c.steps.find((s) => s.key === 'payouts')!.done).toBe(false)
  })
  test('the product step needs one published product with at least 3 photos', () => {
    expect(onboardingChecklist({ ...empty, publishedPhotoCounts: [1, 2] }).steps.find((s) => s.key === 'product')!.done).toBe(false)
    expect(onboardingChecklist({ ...empty, publishedPhotoCounts: [1, 3] }).steps.find((s) => s.key === 'product')!.done).toBe(true)
  })
  test('the Bazaar Day step is left out while no day takes claims, unless the shop already had a booth', () => {
    expect(onboardingChecklist({ ...empty, bazaarDayOpen: false }).steps.map((s) => s.key)).not.toContain('bazaarDay')
    expect(onboardingChecklist({ ...empty, bazaarDayOpen: false }).total).toBe(5)
    const had = onboardingChecklist({ ...empty, bazaarDayOpen: false, hasBooth: true })
    expect(had.steps.find((s) => s.key === 'bazaarDay')!.done).toBe(true)
  })
  test('everything done: next is null', () => {
    const c = onboardingChecklist({ shop: { logo: 'l', cover: 'c', tagline: 't', story: 's' }, verificationStatus: 'verified', payoutStatus: 'active',
      publishedPhotoCounts: [4], storeHoursWindows: 2, hasBooth: true, bazaarDayOpen: false })
    expect([c.done, c.total, c.next]).toEqual([6, 6, null])
  })
})

describe('boothProfileMissing', () => {
  test('lists empty or blank fields in a fixed order; missing keys count as empty', () => {
    expect(boothProfileMissing({})).toEqual(['logo', 'cover', 'tagline', 'story'])
    expect(boothProfileMissing({ logo: 'l', cover: 'c', tagline: ' \n', story: 'About' })).toEqual(['tagline'])
    expect(boothProfileMissing({ logo: 'l', cover: 'c', tagline: 't', story: 's' })).toEqual([])
  })
})

describe('buyerCounts', () => {
  test('counts distinct buyers by email (case-insensitive) and those with more than one order', () => {
    expect(buyerCounts(['a@x.test', 'A@x.test ', 'b@x.test', '', 'c@x.test', 'c@x.test', 'c@x.test'])).toEqual({ buyers: 3, repeatBuyers: 2 })
    expect(buyerCounts([])).toEqual({ buyers: 0, repeatBuyers: 0 })
  })
})
