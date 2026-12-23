// Smarter search (lib/search.ts): typo correction, relevance order. Pure functions, no database.
import { describe, expect, test } from 'bun:test'
import { buildVocabulary, didYouMean, editDistance, relevance, words } from '../src/lib/search'

const vocab = buildVocabulary(['Hand-thrown ceramic mug', 'Leather wallet', 'Personalized leather keychain', 'Beeswax candle', 'Lone Star Leather', 'ceramics', 'candles'])

describe('search', () => {
  test('words and edit distance', () => {
    expect(words('Café Mugs & 2 Cups!')).toEqual(['cafe', 'mugs', 'cups'])
    expect(editDistance('ceramc', 'ceramic')).toBe(1)
    expect(editDistance('lether', 'leather')).toBe(1)
    expect(editDistance('abc', 'xyzxyz', 2)).toBe(3)
  })
  test('corrects typos to words that exist in live listings', () => {
    expect(didYouMean('ceramc mug', vocab)).toBe('ceramic mug')
    expect(didYouMean('lether walet', vocab)).toBe('leather wallet')
    expect(didYouMean('candel', vocab)).toBe('candle')
  })
  test('no suggestion when the words already exist, nothing is close, or the query is too long', () => {
    expect(didYouMean('leather', vocab)).toBeNull()
    expect(didYouMean('xylophone', vocab)).toBeNull()
    expect(didYouMean('ceramc qqqqqqqq', vocab)).toBeNull()
    expect(didYouMean('a b c d e f g', vocab)).toBeNull()
    expect(didYouMean('', vocab)).toBeNull()
  })
  test('relevance puts title matches before description or shop-name matches', () => {
    const items = [
      { title: 'Beeswax candle', description: 'Smells like a leather chair', shop: { name: 'Hive' } },
      { title: 'Wallet', description: '', shop: { name: 'Lone Star Leather' } },
      { title: 'Leather wallet', description: '', shop: { name: 'Hive' }, tags: ['leather'] },
    ]
    const sorted = [...items].sort((a, b) => relevance(b, 'leather wallet') - relevance(a, 'leather wallet'))
    expect(sorted.map((i) => i.title)).toEqual(['Leather wallet', 'Wallet', 'Beeswax candle'])
  })
})
