// Marketplace Admin › Bazaar Days: the schedule form's rules (mirroring the database in #115) and ET ↔ UTC.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = (p) => readFileSync(new URL('../../src/' + p, import.meta.url), 'utf8')
const {
  EMPTY_FORM, adminErrorMessage, canTransition, formFromDay, publishedCount, serverFieldErrors, slugify, utcToZoned, validateForm, zonedToUtc,
} = await import('../../src/lib/bazaarDayAdminRules.ts')
const { monthKey } = await import('../../src/lib/bazaarDayRules.ts')

const FORM = { ...EMPTY_FORM, name: 'January Makers Day', slug: 'january-makers-day', date: '2027-01-16', startTime: '10:00', endTime: '16:00', capacity: '24' }

describe('ET → UTC', () => {
  test('winter (EST, UTC-5) and summer (EDT, UTC-4)', () => {
    assert.equal(zonedToUtc('2027-01-16', '10:00').toISOString(), '2027-01-16T15:00:00.000Z')
    assert.equal(zonedToUtc('2027-07-10', '10:00').toISOString(), '2027-07-10T14:00:00.000Z')
  })
  test('the last day of a month at 11 pm ET is the next day in UTC, but still that month in ET', () => {
    const at = zonedToUtc('2027-01-31', '23:00')
    assert.equal(at.toISOString(), '2027-02-01T04:00:00.000Z')
    assert.equal(monthKey(at), '2027-01')
    assert.deepEqual(utcToZoned(at.toISOString()), { date: '2027-01-31', time: '23:00' })
  })
  test('DST change dates: Mar 14 2027 (spring forward) and Nov 7 2027 (fall back)', () => {
    assert.equal(zonedToUtc('2027-03-13', '10:00').toISOString(), '2027-03-13T15:00:00.000Z', 'day before: EST')
    assert.equal(zonedToUtc('2027-03-14', '10:00').toISOString(), '2027-03-14T14:00:00.000Z', 'change day: EDT')
    assert.equal(zonedToUtc('2027-11-07', '10:00').toISOString(), '2027-11-07T15:00:00.000Z', 'change day: EST again')
    assert.equal(zonedToUtc('2027-11-06', '23:00').toISOString(), '2027-11-07T03:00:00.000Z')
    // A 10 am – 4 pm Bazaar Day on the change day is still six hours long.
    assert.equal(zonedToUtc('2027-03-14', '16:00') - zonedToUtc('2027-03-14', '10:00'), 6 * 3600_000)
  })
  test('round trip and invalid input', () => {
    for (const [d, t] of [['2026-12-31', '23:59'], ['2027-03-14', '03:30'], ['2028-02-29', '00:00']]) assert.deepEqual(utcToZoned(zonedToUtc(d, t).toISOString()), { date: d, time: t })
    assert.equal(zonedToUtc('2027-02-30', '10:00'), null)
    assert.equal(zonedToUtc('2027-01-16', '25:00'), null)
    assert.equal(zonedToUtc('', '10:00'), null)
    assert.deepEqual(utcToZoned(null), { date: '', time: '' })
  })
})

describe('form validation mirrors the database', () => {
  test('a valid form becomes the API body, in UTC', () => {
    const { errors, input } = validateForm({ ...FORM, theme: ' Woodwork ', claimDate: '2027-01-14', claimTime: '23:59' })
    assert.deepEqual(errors, {})
    assert.deepEqual(input, { name: 'January Makers Day', slug: 'january-makers-day', theme: 'Woodwork', description: '', startsAt: '2027-01-16T15:00:00.000Z',
      endsAt: '2027-01-16T21:00:00.000Z', timeZone: 'America/New_York', capacity: 24, claimClosesAt: '2027-01-15T04:59:00.000Z' })
    assert.equal(validateForm(FORM).input.claimClosesAt, null, 'no deadline: claims run until the start')
  })
  test('the description (0020) is trimmed, sent as-is, and limited to 1000 characters', () => {
    assert.equal(validateForm({ ...FORM, description: '  Demos all day.\nFree entry.  ' }).input.description, 'Demos all day.\nFree entry.')
    assert.equal(validateForm({ ...FORM, description: 'x'.repeat(1000) }).errors.description, undefined)
    assert.match(validateForm({ ...FORM, description: 'x'.repeat(1001) }).errors.description, /at most 1000/)
    assert.deepEqual(serverFieldErrors({ details: [{ field: 'description', message: 'Too long' }] }), { description: 'Too long' })
    assert.match(adminErrorMessage({ status: 503, code: 'BAZAAR_DETAILS_UNAVAILABLE' }), /Clear the description/)
  })
  const err = (patch, existing) => validateForm({ ...FORM, ...patch }, existing).errors
  test('end after start', () => {
    assert.match(err({ endTime: '10:00' }).endTime, /after the start/)
    assert.match(err({ endTime: '09:00' }).endTime, /after the start/)
  })
  test('capacity is a whole number above 0', () => {
    for (const c of ['0', '-3', '2.5', 'abc', '']) assert.ok(err({ capacity: c }).capacity, c)
    assert.match(err({ capacity: '9999' }).capacity, /at most/)
  })
  test('the claim deadline must be before the start, with both date and time', () => {
    assert.match(err({ claimDate: '2027-01-16', claimTime: '10:00' }).claimDate, /before the Bazaar Day starts/)
    assert.match(err({ claimDate: '2027-01-17', claimTime: '09:00' }).claimDate, /before/)
    assert.match(err({ claimDate: '2027-01-14' }).claimTime, /both the date and the time/)
    assert.match(err({ claimTime: '09:00' }).claimDate, /both the date and the time/)
  })
  test('slug format and required fields', () => {
    for (const s of ['January', 'jan--day', '-jan', 'jan_day', 'ja']) assert.ok(err({ slug: s }).slug, s)
    assert.ok(err({ name: ' ' }).name); assert.ok(err({ date: '' }).date); assert.ok(err({ startTime: '' }).startTime)
  })
  test('editing a published Bazaar Day: capacity can’t go below the claimed booths', () => {
    assert.match(err({ capacity: '9' }, { status: 'published', claimedCount: 12 }).capacity, /12 booths are already claimed/)
    assert.equal(err({ capacity: '12' }, { status: 'published', claimedCount: 12 }).capacity, undefined)
    assert.equal(err({ capacity: '1' }, { status: 'draft', claimedCount: 0 }).capacity, undefined)
  })
  test('slug from the name', () => {
    assert.equal(slugify('Spring Makers Bazaar!'), 'spring-makers-bazaar')
    assert.equal(slugify('  Crème & Clay — Day 2 '), 'creme-and-clay-day-2')
  })
  test('server 422 field errors land on the form fields', () => {
    assert.deepEqual(serverFieldErrors({ status: 422, details: [{ field: 'slug', message: 'Taken' }, { field: 'endsAt', message: 'Too early' }, { field: 'claimClosesAt', message: 'Late' }, { field: 'other', message: 'x' }] }),
      { slug: 'Taken', endTime: 'Too early', claimDate: 'Late' })
  })
  test('editing fills the form in ET', () => {
    const f = formFromDay({ name: 'X', slug: 'x-day', theme: null, description: '', startsAt: '2027-02-01T03:00:00.000Z', endsAt: '2027-02-01T04:30:00.000Z', timeZone: 'America/New_York', capacity: 5, claimClosesAt: null })
    assert.deepEqual([f.date, f.startTime, f.endTime, f.claimDate, f.theme, f.capacity], ['2027-01-31', '22:00', '23:30', '', '', '5'])
  })
  test('a deadline equal to the start (the API’s "until the start") shows as empty and saves again', () => {
    const day = { name: 'Makers Day', slug: 'makers-day', theme: null, description: '', startsAt: '2027-01-15T15:00:00.000Z', endsAt: '2027-01-15T21:00:00.000Z', timeZone: 'America/New_York', capacity: 5, claimClosesAt: '2027-01-15T15:00:00.000Z' }
    const f = formFromDay(day)
    assert.deepEqual([f.claimDate, f.claimTime], ['', ''])
    const { errors, input } = validateForm(f, { status: 'draft', claimedCount: 0 })
    assert.deepEqual(errors, {}); assert.equal(input.claimClosesAt, null)
    assert.equal(formFromDay({ ...day, claimClosesAt: '2027-01-13T15:00:00.000Z' }).claimDate, '2027-01-13')
  })
})

describe('status transitions and messages', () => {
  test('draft → published/cancelled, published → cancelled, nothing back', () => {
    assert.ok(canTransition('draft', 'published')); assert.ok(canTransition('draft', 'cancelled')); assert.ok(canTransition('published', 'cancelled'))
    assert.ok(!canTransition('published', 'draft')); assert.ok(!canTransition('cancelled', 'published')); assert.ok(!canTransition('cancelled', 'cancelled'))
  })
  test('friendly messages for 401/403/404/409/422/429', () => {
    for (const s of [401, 403, 404, 409, 422, 429, 500]) assert.ok(adminErrorMessage({ status: s }).length > 10, s)
    assert.match(adminErrorMessage({ status: 403 }), /Super Admin/)
    assert.equal(publishedCount([{ status: 'published' }, { status: 'draft' }, { status: 'cancelled' }]), 1)
  })
})

describe('wiring', () => {
  test('Marketplace Admin nav and page use the existing settings:manage permission; no browser dialogs', () => {
    assert.match(src('dashboard/DashboardShell.tsx'), /label: 'Bazaar Days', url: '\/admin\/bazaar-days', icon: CalendarDays, perm: 'settings:manage'/)
    const page = src('admin/BazaarDays.tsx')
    assert.match(page, /BAZAAR_DAYS_PERMISSION = 'settings:manage'/)
    assert.doesNotMatch(page, /\b(window\.)?(confirm|alert)\(/)
    assert.doesNotMatch(page, /\.email\b|addressLine|\.address\b/, 'no seller emails or addresses')
    assert.doesNotMatch(page, /from '\.\.\/api'|mocks\//)
  })
})
