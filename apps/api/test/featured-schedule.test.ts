import { describe, expect, test } from 'bun:test'
import { activeFeatured, featuredScheduleErrors, mergeFeatured, readFeaturedSchedule } from '../src/lib/featured-schedule'

const slot = (o: any = {}) => ({ kind: 'shop', targetId: 'shp_1', startsAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-08T00:00:00Z', ...o })

describe('featured schedule', () => {
  test('accepts a valid schedule and an empty one', () => {
    expect(featuredScheduleErrors([])).toEqual([])
    expect(featuredScheduleErrors([slot(), slot({ kind: 'product', targetId: 'prd_1' })])).toEqual([])
  })
  test('rejects bad shapes with field paths', () => {
    expect(featuredScheduleErrors({})[0].field).toBe('featuredSchedule')
    expect(featuredScheduleErrors(Array(25).fill(slot()))[0].field).toBe('featuredSchedule')
    expect(featuredScheduleErrors([null])[0].field).toBe('featuredSchedule.0')
    const e = featuredScheduleErrors([slot(), slot({ kind: 'booth', targetId: ' ', startsAt: 'soon', endsAt: '2026-12-01' })]).map((x) => x.field)
    expect(e).toEqual(['featuredSchedule.1.kind', 'featuredSchedule.1.targetId', 'featuredSchedule.1.startsAt', 'featuredSchedule.1.endsAt'])
  })
  test('end must follow start and span at most 90 days', () => {
    expect(featuredScheduleErrors([slot({ endsAt: '2026-12-01T00:00:00Z' })])[0].message).toMatch(/after the start/)
    expect(featuredScheduleErrors([slot({ endsAt: '2027-03-02T00:00:00Z' })])[0].message).toMatch(/90 days/)
    expect(featuredScheduleErrors([slot({ endsAt: '2027-03-01T00:00:00Z' })])).toEqual([])
  })
  test('reading drops malformed entries and normalises times', () => {
    const r = readFeaturedSchedule([slot({ startsAt: '2026-12-01T00:00:00-05:00' }), { kind: 'x' }, 'junk'])
    expect(r).toEqual([{ kind: 'shop', targetId: 'shp_1', startsAt: '2026-12-01T05:00:00.000Z', endsAt: '2026-12-08T00:00:00.000Z' }])
    expect(readFeaturedSchedule(null)).toEqual([])
  })
  test('active slots: start inclusive, end exclusive, earliest start first, no repeats', () => {
    const s = readFeaturedSchedule([
      slot({ targetId: 'b', startsAt: '2026-12-03T00:00:00Z' }), slot({ targetId: 'a' }), slot({ targetId: 'a', startsAt: '2026-12-02T00:00:00Z' }),
      slot({ targetId: 'later', startsAt: '2026-12-20T00:00:00Z', endsAt: '2026-12-21T00:00:00Z' }), slot({ kind: 'product', targetId: 'p' }),
    ])
    expect(activeFeatured(s, 'shop', Date.parse('2026-12-04T00:00:00Z'))).toEqual(['a', 'b'])
    expect(activeFeatured(s, 'shop', Date.parse('2026-12-01T00:00:00Z'))).toEqual(['a'])
    expect(activeFeatured(s, 'shop', Date.parse('2026-12-08T00:00:00Z'))).toEqual([])
    expect(activeFeatured(s, 'product', Date.parse('2026-12-04T00:00:00Z'))).toEqual(['p'])
  })
  test('merge puts scheduled first, skips hidden ones and duplicates', () => {
    const out = mergeFeatured(['c', 'gone', 'a'], [{ id: 'a' }, { id: 'c' }], [{ id: 'a' }, { id: 'b' }])
    expect(out.map((x) => x.id)).toEqual(['c', 'a', 'b'])
  })
})
