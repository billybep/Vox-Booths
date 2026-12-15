import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { MAX_REVIEW_PHOTOS, isReviewPhotoFor, parseReviewPhotos, reviewPhotoKey, reviewPhotos } from '../src/lib/review-photos'

// Review photos (WP8, migration 0019). Pure checks here; the routes run in an isolated child with a fake database.
const local = { publicUrl: 'https://api.example.test' }
const s3 = { publicUrl: 'https://api.example.test', s3PublicBaseUrl: 'https://media.example.test/vb' }
const own = (vo: string, f = 'rp_1.jpg') => `https://api.example.test/uploads/reviews_${vo}_${f}`

describe('review photo URLs', () => {
  test('the storage key names the vendor order', () => expect(reviewPhotoKey('vo_1', 'rp_a', 'jpg')).toBe('reviews/vo_1/rp_a.jpg'))
  test('this order\'s own uploads pass, local and S3', () => {
    expect(isReviewPhotoFor(own('vo_1'), 'vo_1', local)).toBe(true)
    expect(isReviewPhotoFor('https://media.example.test/vb/reviews/vo_1/rp_1.webp', 'vo_1', s3)).toBe(true)
  })
  test.each([
    ['another order', own('vo_2')],
    ['a prefix of another order id', own('vo_10')],
    ['a listing photo', 'https://api.example.test/uploads/shp_1_m_abc.jpg'],
    ['an outside link', 'https://evil.example.test/uploads/reviews_vo_1_rp_1.jpg'],
    ['a query string', own('vo_1') + '?x=1'],
    ['S3 under another order', 'https://media.example.test/vb/reviews/vo_2/rp_1.webp'],
    ['not a string', 42],
  ])('%s is refused', (_label, url) => expect(isReviewPhotoFor(url, 'vo_1', s3)).toBe(false))
})

describe('parseReviewPhotos', () => {
  test('missing or null means no photos', () => {
    expect(parseReviewPhotos(undefined, 'vo_1', local)).toEqual({ photos: [], details: [] })
    expect(parseReviewPhotos(null, 'vo_1', local)).toEqual({ photos: [], details: [] })
  })
  test(`up to ${MAX_REVIEW_PHOTOS} of this order's photos are kept in order`, () => {
    const list = [own('vo_1', 'rp_c.jpg'), own('vo_1', 'rp_a.png'), own('vo_1', 'rp_b.webp')]
    expect(parseReviewPhotos(list, 'vo_1', local)).toEqual({ photos: list, details: [] })
  })
  test.each([
    ['not a list', own('vo_1'), 'Photos must be a list'],
    ['four photos', [1, 2, 3, 4].map((n) => own('vo_1', `rp_${n}.jpg`)), 'Add at most 3 photos'],
    ['the same photo twice', [own('vo_1'), own('vo_1')], 'Each photo can be added once'],
    ['another order\'s photo', [own('vo_1'), own('vo_2')], 'Upload photos with the review form'],
  ])('%s is a 422 detail on photos', (_label, value, message) => {
    expect(parseReviewPhotos(value, 'vo_1', local)).toEqual({ photos: [], details: [{ field: 'photos', message }] })
  })
  test('stored rows: [] before 0019, strings only', () => {
    expect(reviewPhotos({})).toEqual([])
    expect(reviewPhotos({ photos: ['a', 3, null, 'b'] })).toEqual(['a', 'b'])
  })
})

// Route checks keep their module mocks in a child process, away from the other suites.
if (process.env.VB_REVIEW_PHOTOS_CHILD === '1') {
  await import('./review-photos.cases')
} else {
  test('review photo routes (isolated, no database)', async () => {
    const child = Bun.spawn([process.execPath, 'test', './test/review-photos.test.ts'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, VB_REVIEW_PHOTOS_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    })
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (exitCode !== 0) console.log(stdout + stderr)
    expect(exitCode, 'Isolated review photo route suite must pass').toBe(0)
  }, 120_000)
}
