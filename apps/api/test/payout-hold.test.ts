import { describe, expect, test } from 'bun:test'
import { payoutHeld, payoutHoldErrors, payoutHoldUntil, readPayoutHold } from '../src/lib/payout-hold'

describe('payout hold for new sellers', () => {
  test('off, malformed or missing settings mean no hold', () => {
    for (const v of [undefined, null, {}, { enabled: 'yes', days: 7 }, { enabled: false, days: 7 }]) expect(readPayoutHold(v).enabled).toBe(false)
    expect(payoutHoldUntil('2026-12-01T15:00:00Z', { enabled: false, days: 14 })).toBeNull()
  })
  test('the hold ends `days` days after the first paid sale; no sale yet means no hold', () => {
    expect(payoutHoldUntil('2026-12-01T15:00:00Z', { enabled: true, days: 14 })).toBe('2026-12-15T15:00:00.000Z')
    expect(payoutHoldUntil(null, { enabled: true, days: 14 })).toBeNull()
    expect(payoutHoldUntil('not a date', { enabled: true, days: 14 })).toBeNull()
  })
  test('held strictly before the end, released at it', () => {
    const until = '2026-12-15T15:00:00.000Z'
    expect(payoutHeld(until, Date.parse(until) - 1)).toBe(true)
    expect(payoutHeld(until, Date.parse(until))).toBe(false)
    expect(payoutHeld(null, 0)).toBe(false)
  })
  test('stored days are clamped to 1-60 and default to 14', () => {
    expect(readPayoutHold({ enabled: true, days: 500 }).days).toBe(60)
    expect(readPayoutHold({ enabled: true, days: 0 }).days).toBe(1)
    expect(readPayoutHold({ enabled: true, days: 2.5 }).days).toBe(14)
  })
  test('admin input: a boolean switch and whole days from 1 to 60', () => {
    expect(payoutHoldErrors({ enabled: true, days: 14 })).toEqual([])
    expect(payoutHoldErrors({ enabled: false, days: 60 })).toEqual([])
    expect(payoutHoldErrors({ enabled: 'on', days: 14 })[0]!.field).toBe('payoutHold')
    expect(payoutHoldErrors([true, 14])[0]!.field).toBe('payoutHold')
    for (const days of [0, 61, 7.5, '14']) expect(payoutHoldErrors({ enabled: true, days })[0]!.field).toBe('payoutHold.days')
  })
})
