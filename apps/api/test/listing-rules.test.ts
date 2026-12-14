import { describe, expect, test } from 'bun:test'
import { publishPhotoProblem } from '../src/lib/listing-rules'

const MSG = (n: number) => `Add at least 3 photos to publish (you have ${n}). You can save it as a draft for now.`
const photos = (n: number) => Array.from({ length: n }, (_, i) => `/uploads/p${i}.jpg`)

describe('publishPhotoProblem', () => {
  test('publishing a new listing needs 3 photos', () => {
    expect(publishPhotoProblem('published', 2, null)).toBe(MSG(2))
    expect(publishPhotoProblem('published', 3, null)).toBeNull()
  })
  test('a draft may have fewer photos (and none is left to the "at least one" rule)', () => {
    expect(publishPhotoProblem('draft', 1, null)).toBeNull()
    expect(publishPhotoProblem('published', 0, null)).toBeNull()
  })
  test('publishing a draft that had fewer photos still needs 3', () => {
    expect(publishPhotoProblem('published', 1, { status: 'draft', images: photos(1) })).toBe(MSG(1))
  })
  test('a listing published before the rule keeps what it has, but may not drop photos', () => {
    expect(publishPhotoProblem('published', 1, { status: 'published', images: photos(1) })).toBeNull()
    expect(publishPhotoProblem('published', 2, { status: 'published', images: photos(1) })).toBeNull()
    expect(publishPhotoProblem('published', 1, { status: 'published', images: photos(2) })).toBe(MSG(1))
    expect(publishPhotoProblem('published', 2, { status: 'published', images: photos(5) })).toBe(MSG(2))
  })
})
