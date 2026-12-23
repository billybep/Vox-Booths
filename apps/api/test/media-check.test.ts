import { describe, expect, test } from 'bun:test'
import { detectMediaType, isAllowedMediaUrl } from '../src/lib/media-check'
import { loadEnv } from '../src/lib/env'

// Pure checks: no database, network or module mocks.
const head = (bytes: number[] | string) => { const b = new Uint8Array(64); b.set(typeof bytes === 'string' ? Buffer.from(bytes) : bytes); return b }

describe('detectMediaType reads the first bytes', () => {
  test.each([
    [[0xff, 0xd8, 0xff, 0xe0], 'image/jpeg'], [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png'],
    [[...Buffer.from('RIFF'), 1, 2, 3, 4, ...Buffer.from('WEBP')], 'image/webp'], [[0, 0, 0, 32, ...Buffer.from('ftypmp42')], 'video/mp4'],
    [[0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x84, ...Buffer.from('webm')], 'video/webm'],
  ] as const)('%p is %s', (bytes, type) => { expect(detectMediaType(head(bytes as unknown as number[]))).toBe(type) })
  test.each([
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>', '<?xml version="1.0"?><svg/>', '<!doctype html><html>', 'GIF89a', '%PDF-1.7', 'RIFF\0\0\0\0WAVEfmt ',
  ])('%p is refused', (content) => { expect(detectMediaType(head(content))).toBeNull() })
  test('an EBML (Matroska) file that is not WebM is refused', () => {
    expect(detectMediaType(head([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x88, ...Buffer.from('matroska')]))).toBeNull()
  })
})

describe('isAllowedMediaUrl', () => {
  const rules = { publicUrl: 'https://api.voxbazaar.test', s3PublicBaseUrl: 'https://media.voxbazaar.test/listings', allowlist: ['https://images.partner.test'] }
  test.each([
    'https://api.voxbazaar.test/uploads/shp_1_m_abc.jpg', 'https://media.voxbazaar.test/listings/shp_1/m_abc.webp', 'https://images.partner.test/a/b.png',
  ])('%s is allowed', (url) => { expect(isAllowedMediaUrl(url, rules)).toBe(true) })
  test.each([
    'https://evil.example/a.jpg', 'https://api.voxbazaar.test/uploads/../secret', 'https://api.voxbazaar.test/uploads/a.jpg?x=1', 'https://api.voxbazaar.test/elsewhere/a.jpg',
    'https://media.voxbazaar.test/other/a.jpg', 'https://media.voxbazaar.test/listings/', 'http://images.partner.test/a.png', 'https://user:pw@images.partner.test/a.png',
    'javascript:alert(1)', 'data:image/png;base64,AAAA', 'not a url', 42, null,
  ])('%p is refused', (url) => { expect(isAllowedMediaUrl(url, rules)).toBe(false) })
  test('a missing or invalid base URL never throws and allows nothing for it', () => {
    expect(isAllowedMediaUrl('https://x.test/uploads/a.jpg', { publicUrl: '' })).toBe(false)
    expect(isAllowedMediaUrl('https://x.test/uploads/a.jpg', { publicUrl: 'not a url' })).toBe(false)
  })
})

describe('MEDIA_URL_ALLOWLIST', () => {
  test('defaults to empty and accepts exact https origins', () => {
    expect(loadEnv({ NODE_ENV: 'test' }).mediaUrlAllowlist).toEqual([])
    expect(loadEnv({ NODE_ENV: 'test', MEDIA_URL_ALLOWLIST: 'https://a.test, https://b.test' }).mediaUrlAllowlist).toEqual(['https://a.test', 'https://b.test'])
  })
  test.each(['http://a.test', 'https://a.test/path', '*', 'a.test'])('%s stops the API at startup', (value) => {
    expect(() => loadEnv({ NODE_ENV: 'test', MEDIA_URL_ALLOWLIST: value })).toThrow('MEDIA_URL_ALLOWLIST entries must be exact https origins')
  })
})

describe('media storage configuration (Cloudflare R2 / S3)', () => {
  const base = { NODE_ENV: 'test' }
  const r2 = { S3_BUCKET: 'voxbooths-media', S3_ENDPOINT: 'https://acc123.r2.cloudflarestorage.com', S3_ACCESS_KEY_ID: 'AKIDEXAMPLE', S3_SECRET_ACCESS_KEY: 'example-secret-value', S3_PUBLIC_BASE_URL: 'https://media.example.com/' }
  test('none set: files stay on the API disk', () => {
    expect(loadEnv(base).s3.bucket).toBe('')
  })
  test('all five set: accepted, public address without a trailing slash', () => {
    const s3 = loadEnv({ ...base, ...r2 }).s3
    expect(s3).toMatchObject({ bucket: 'voxbooths-media', endpoint: 'https://acc123.r2.cloudflarestorage.com', publicBaseUrl: 'https://media.example.com' })
  })
  test('a half-filled set is refused and names what is missing, never a value', () => {
    let message = ''
    try { loadEnv({ ...base, S3_BUCKET: 'voxbooths-media', S3_SECRET_ACCESS_KEY: 'example-secret-value' }) } catch (err) { message = String(err) }
    expect(message).toContain('Missing: S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_PUBLIC_BASE_URL')
    expect(message).not.toContain('example-secret-value')
  })
  test('endpoint and public address must be https', () => {
    expect(() => loadEnv({ ...base, ...r2, S3_PUBLIC_BASE_URL: 'http://media.example.com' })).toThrow(/S3_PUBLIC_BASE_URL must be/)
    expect(() => loadEnv({ ...base, ...r2, S3_ENDPOINT: 'acc123.r2.cloudflarestorage.com' })).toThrow(/S3_ENDPOINT must be/)
  })
})
