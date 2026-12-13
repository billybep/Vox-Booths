import { describe, expect, test } from 'bun:test'
import { readStoreHours, storeHoursStatus, todayOrder, validateStoreHours, EMPTY_STORE_HOURS } from '../src/lib/store-hours'

// 2026-12-12 is a Saturday. 15:00 UTC = 10:00 ET (EST, UTC-5) = 7:00 PT.
const at = (iso: string) => new Date(iso)
const sat = (day = 6) => ({ timeZone: 'America/New_York', weekly: [{ day, opens: '10:00', closes: '14:00' }, { day, opens: '16:00', closes: '18:30' }] })

describe('validateStoreHours', () => {
  test('accepts a schedule and sorts it', () => {
    const r = validateStoreHours({ timeZone: 'America/Chicago', weekly: [{ day: 6, opens: '16:00', closes: '17:00' }, { day: 1, opens: '09:30', closes: '12:00' }, { day: 6, opens: '10:00', closes: '12:00' }] })
    expect(r).toEqual({ value: { timeZone: 'America/Chicago', weekly: [{ day: 1, opens: '09:30', closes: '12:00' }, { day: 6, opens: '10:00', closes: '12:00' }, { day: 6, opens: '16:00', closes: '17:00' }] } })
  })
  test('an empty week is allowed (no store hours)', () => expect(validateStoreHours({ weekly: [] })).toEqual({ value: EMPTY_STORE_HOURS }))
  test.each([
    [{ timeZone: 'Europe/Paris', weekly: [] }, 'timeZone'],
    [{ weekly: 'mon' }, 'weekly'],
    [{ weekly: [{ day: 7, opens: '10:00', closes: '11:00' }] }, 'weekly.0.day'],
    [{ weekly: [{ day: 1, opens: '10:15', closes: '11:00' }] }, 'weekly.0.opens'],
    [{ weekly: [{ day: 1, opens: '10:00', closes: '24:00' }] }, 'weekly.0.closes'],
    [{ weekly: [{ day: 1, opens: '11:00', closes: '11:00' }] }, 'weekly.0.closes'],
    [{ weekly: [{ day: 1, opens: '10:00', closes: '12:00' }, { day: 1, opens: '11:30', closes: '13:00' }] }, 'weekly'],
    [{ weekly: [1, 2, 3, 4].map((h) => ({ day: 2, opens: `0${h}:00`, closes: `0${h}:30` })) }, 'weekly'],
  ])('refuses %j on %s', (body, field) => {
    const r = validateStoreHours(body) as any
    expect(r.details?.map((d: any) => d.field)).toContain(field)
  })
})

describe('storeHoursStatus', () => {
  test('open inside a window, in the shop time zone', () => {
    expect(storeHoursStatus(sat(), at('2026-12-12T15:30:00Z'))).toEqual({ openNow: true, hoursToday: '10 AM – 2 PM, 4 PM – 6:30 PM ET', opensNext: null })
  })
  test('between windows: closed, opens next later today', () => {
    expect(storeHoursStatus(sat(), at('2026-12-12T20:00:00Z'))).toEqual({ openNow: false, hoursToday: '10 AM – 2 PM, 4 PM – 6:30 PM ET', opensNext: '4 PM ET' })
  })
  test('closing time is exclusive', () => expect(storeHoursStatus(sat(), at('2026-12-12T19:00:00Z')).openNow).toBe(false))
  test('another day: no hours today', () => expect(storeHoursStatus(sat(), at('2026-12-13T15:30:00Z'))).toEqual({ openNow: false, hoursToday: null, opensNext: null }))
  test('a Pacific shop is not open at 10 AM Eastern', () => {
    const pt = { timeZone: 'America/Los_Angeles', weekly: [{ day: 6, opens: '10:00', closes: '14:00' }] }
    expect(storeHoursStatus(pt, at('2026-12-12T15:30:00Z'))).toEqual({ openNow: false, hoursToday: '10 AM – 2 PM PT', opensNext: '10 AM PT' })
  })
  test('open booths sort before booths opening later, closed ones last', () => {
    const now = at('2026-12-12T20:00:00Z')
    const open = { timeZone: 'America/Los_Angeles', weekly: [{ day: 6, opens: '11:00', closes: '14:00' }] }
    expect(todayOrder(open, now)).toBe(0)
    expect(todayOrder(sat(), now)).toBeGreaterThan(0)
    expect(todayOrder({ timeZone: 'America/New_York', weekly: [{ day: 6, opens: '09:00', closes: '10:00' }] }, now)).toBe(10_000)
  })
})

describe('readStoreHours', () => {
  test('missing or malformed values read as an empty schedule', () => {
    expect(readStoreHours(undefined)).toEqual(EMPTY_STORE_HOURS)
    expect(readStoreHours({ timeZone: 'Mars/Base', weekly: [{ day: 9 }] })).toEqual(EMPTY_STORE_HOURS)
  })
})
