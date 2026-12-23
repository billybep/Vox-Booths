import { describe, expect, test } from 'bun:test'
import { clipQuote, shortName } from '../src/lib/home-proof'

describe('home social proof helpers', () => {
  test('buyers are shown as first name and last initial', () => {
    expect(shortName('Jane Parker')).toBe('Jane P.')
    expect(shortName('  maria  de la cruz ')).toBe('Maria C.')
    expect(shortName('jane')).toBe('Jane')
    expect(shortName('')).toBeNull()
    expect(shortName(null)).toBeNull()
  })
  test('quotes are cut on a word boundary with an ellipsis', () => {
    expect(clipQuote('Short and sweet.')).toBe('Short and sweet.')
    const long = 'Beautiful glaze and it arrived well packed. '.repeat(10)
    const q = clipQuote(long, 60)
    expect(q.length).toBeLessThanOrEqual(60)
    expect(q.endsWith('…')).toBe(true)
    expect(q).not.toMatch(/\s…$/)
    expect(clipQuote('a\n\n  b')).toBe('a b')
  })
})
