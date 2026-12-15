import { describe, expect, test } from 'bun:test'
import { readStoreHours, storeHoursStatus, todayOrder, validateStoreHours, EMPTY_STORE_HOURS } from '../src/lib/store-hours'

// 2026-12-12 is a Saturday. 15:00 UTC = 10:00 ET (EST, UTC-5) = 7:00 PT.
const at = (iso: string) => new Date(iso)
const sat = (day = 6) => ({ timeZone: 'America/New_York', weekly: [{ day, opens: '10:00', closes: '14:00' }, { day, opens: '16:00', closes: '18:30' }] })

describe('validateStoreHours', () => {
  test('accepts a schedule and sorts it', () => {
    const r = validateStoreHours({ timeZone: 'America/Chicago', weekly: [{ day: 6, opens: '16:00', closes: '17:00' }, { day: 1, opens: '09:30', closes: '12:00' }, { day: 6, opens: '10:00', closes: '12:00' }] })
    expect(r).toEqual({ value: { timeZone: 'America/Chicago', weekly: [{ day: 1, opens: '09:30', closes: '12:00' }, { day: 6, opens: '10:00', closes: '12:00' }, { day: 6, opens: '16:00', closes: '17:00' }], closures: [] } })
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
    expect(storeHoursStatus(sat(), at('2026-12-12T15:30:00Z'))).toEqual({ openNow: true, hoursToday: '10 AM – 2 PM, 4 PM – 6:30 PM ET', opensNext: null, closedToday: null, nextClosure: null })
  })
  test('between windows: closed, opens next later today', () => {
    expect(storeHoursStatus(sat(), at('2026-12-12T20:00:00Z'))).toEqual({ openNow: false, hoursToday: '10 AM – 2 PM, 4 PM – 6:30 PM ET', opensNext: '4 PM ET', closedToday: null, nextClosure: null })
  })
  test('closing time is exclusive', () => expect(storeHoursStatus(sat(), at('2026-12-12T19:00:00Z')).openNow).toBe(false))
  test('another day: no hours today', () => expect(storeHoursStatus(sat(), at('2026-12-13T15:30:00Z'))).toEqual({ openNow: false, hoursToday: null, opensNext: null, closedToday: null, nextClosure: null }))
  test('a Pacific shop is not open at 10 AM Eastern', () => {
    const pt = { timeZone: 'America/Los_Angeles', weekly: [{ day: 6, opens: '10:00', closes: '14:00' }] }
    expect(storeHoursStatus(pt, at('2026-12-12T15:30:00Z'))).toEqual({ openNow: false, hoursToday: '10 AM – 2 PM PT', opensNext: '10 AM PT', closedToday: null, nextClosure: null })
  })
  test('open booths sort before booths opening later, closed ones last', () => {
    const now = at('2026-12-12T20:00:00Z')
    const open = { timeZone: 'America/Los_Angeles', weekly: [{ day: 6, opens: '11:00', closes: '14:00' }] }
    expect(todayOrder(open, now)).toBe(0)
    expect(todayOrder(sat(), now)).toBeGreaterThan(0)
    expect(todayOrder({ timeZone: 'America/New_York', weekly: [{ day: 6, opens: '09:00', closes: '10:00' }] }, now)).toBe(10_000)
  })
})

describe('days off (closures)', () => {
  const NOW = at('2026-12-12T15:30:00Z') // Saturday Dec 12, 10:30 AM ET
  const withOff = (closures: any[]) => ({ ...sat(), closures })
  test('validates days off and drops ones that already ended', () => {
    const r = validateStoreHours({ weekly: [], closures: [{ start: '2026-12-24', end: '2026-12-26', note: ' Holidays ' }, { start: '2026-12-01', end: '2026-12-11' }] }, [], NOW) as any
    expect(r.value.closures).toEqual([{ start: '2026-12-24', end: '2026-12-26', note: 'Holidays' }])
  })
  test('without closures in the body, the current ones are kept', () => {
    const current = [{ start: '2026-12-24', end: '2026-12-26', note: '' }]
    expect((validateStoreHours({ weekly: [] }, current, NOW) as any).value.closures).toEqual(current)
    expect((validateStoreHours({ weekly: [], closures: [] }, current, NOW) as any).value.closures).toEqual([])
  })
  test.each([
    [{ start: '2026-02-30', end: '2026-03-01' }, 'closures.0.start'],
    [{ start: '2026-12-20', end: 'soon' }, 'closures.0.end'],
    [{ start: '2026-12-20', end: '2026-12-19' }, 'closures.0.end'],
    [{ start: '2026-12-20', end: '2027-02-18' }, 'closures.0.end'],
    [{ start: '2026-12-20', end: '2026-12-21', note: 'x'.repeat(81) }, 'closures.0.note'],
  ])('refuses %j on %s', (c, field) => {
    expect(((validateStoreHours({ weekly: [], closures: [c] }, [], NOW) as any).details ?? []).map((d: any) => d.field)).toContain(field)
  })
  test('a closure of exactly 60 days is allowed; more than 12 are refused', () => {
    expect('value' in validateStoreHours({ weekly: [], closures: [{ start: '2026-12-20', end: '2027-02-17' }] }, [], NOW)).toBe(true)
    const many = Array.from({ length: 13 }, (_, i) => ({ start: `2027-01-${String(i + 1).padStart(2, '0')}`, end: `2027-01-${String(i + 1).padStart(2, '0')}` }))
    expect(((validateStoreHours({ weekly: [], closures: many }, [], NOW) as any).details ?? []).map((d: any) => d.field)).toContain('closures')
  })
  test('during days off the booth is closed all day, with the note and the day it is back', () => {
    const s = storeHoursStatus(withOff([{ start: '2026-12-11', end: '2026-12-13', note: 'Craft fair trip' }]), NOW)
    expect(s).toEqual({ openNow: false, hoursToday: null, opensNext: null, closedToday: { note: 'Craft fair trip', until: '2026-12-13', backOn: 'Mon, Dec 14' }, nextClosure: null })
    expect(todayOrder(withOff([{ start: '2026-12-12', end: '2026-12-12', note: '' }]), NOW)).toBe(10_000)
  })
  test('back-to-back closures count as one break', () => {
    const s = storeHoursStatus(withOff([{ start: '2026-12-12', end: '2026-12-13', note: '' }, { start: '2026-12-14', end: '2026-12-15', note: '' }, { start: '2027-01-01', end: '2027-01-01', note: 'New Year' }]), NOW)
    expect(s.closedToday?.backOn).toBe('Wed, Dec 16')
    expect(s.nextClosure).toEqual({ start: '2027-01-01', end: '2027-01-01', note: 'New Year', label: 'Jan 1' })
  })
  test('the next closure is announced while the booth keeps its hours today', () => {
    const s = storeHoursStatus(withOff([{ start: '2026-12-30', end: '2027-01-02', note: '' }]), NOW)
    expect(s.openNow).toBe(true)
    expect(s.nextClosure?.label).toBe('Dec 30 – Jan 2')
    expect(storeHoursStatus(withOff([{ start: '2026-12-24', end: '2026-12-26', note: '' }]), NOW).nextClosure?.label).toBe('Dec 24 – 26')
  })
  test('the date is the shop\'s own: 11 PM Friday in Los Angeles is still before a Saturday closure', () => {
    const pt = { timeZone: 'America/Los_Angeles', weekly: [{ day: 5, opens: '20:00', closes: '23:30' }], closures: [{ start: '2026-12-12', end: '2026-12-12', note: '' }] }
    const s = storeHoursStatus(pt, at('2026-12-12T07:10:00Z')) // Fri Dec 11, 11:10 PM PT
    expect([s.openNow, s.closedToday, s.nextClosure?.start]).toEqual([true, null, '2026-12-12'])
  })
  test('reading drops ended and malformed closures', () => {
    const h = readStoreHours({ timeZone: 'America/New_York', weekly: [], closures: [{ start: '2026-12-01', end: '2026-12-02' }, { start: 'x', end: 'y' }, { start: '2026-12-12', end: '2026-12-12', note: 5 }] }, NOW)
    expect(h.closures).toEqual([{ start: '2026-12-12', end: '2026-12-12', note: '' }])
  })
})

describe('readStoreHours', () => {
  test('missing or malformed values read as an empty schedule', () => {
    expect(readStoreHours(undefined)).toEqual(EMPTY_STORE_HOURS)
    expect(readStoreHours({ timeZone: 'Mars/Base', weekly: [{ day: 9 }] })).toEqual(EMPTY_STORE_HOURS)
  })
})
