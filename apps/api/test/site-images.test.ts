import { describe, expect, test } from 'bun:test'
import { siteImage, SITE_IMAGE_SLOTS } from '@voxbazaar/shared'
import { imageDimensions } from '../src/lib/media-check'
import { parseListingImages, parseOptionalImage, parseSiteImage } from '../src/lib/site-images'

// Pure checks: no database, network or module mocks.
const rules = { publicUrl: 'https://api.voxbazaar.test', s3PublicBaseUrl: 'https://media.voxbazaar.test/m', allowlist: [] }
const own = (n: string) => `https://media.voxbazaar.test/m/staff/${n}.webp`

describe('imageDimensions reads the header', () => {
  test('PNG', () => {
    const b = new Uint8Array(32); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...Buffer.from('IHDR'), 0, 0, 0x07, 0x80, 0, 0, 0x04, 0x38])
    expect(imageDimensions(b, 'image/png')).toEqual({ width: 1920, height: 1080 })
  })
  test('JPEG with an APP1 block before the frame header', () => {
    const app1 = [0xff, 0xe1, 0x00, 0x10, ...new Array(14).fill(0)]
    const sof = [0xff, 0xc2, 0x00, 0x11, 0x08, 0x03, 0x20, 0x04, 0xb0, 0x03]
    expect(imageDimensions(new Uint8Array([0xff, 0xd8, ...app1, ...sof, 0, 0]), 'image/jpeg')).toEqual({ width: 1200, height: 800 })
  })
  test('WebP lossy, lossless and extended', () => {
    const riff = (chunk: string, body: number[]) => { const b = new Uint8Array(40); b.set([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), ...Buffer.from(chunk), 0, 0, 0, 0, ...body]); return b }
    expect(imageDimensions(riff('VP8X', [0, 0, 0, 0, 0x7f, 0x07, 0x00, 0x37, 0x04, 0x00]), 'image/webp')).toEqual({ width: 1920, height: 1080 })
    expect(imageDimensions(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x80, 0x07, 0x38, 0x04]), 'image/webp')).toEqual({ width: 1920, height: 1080 })
    // VP8L: 14 bits width-1, 14 bits height-1 after the 0x2f signature. 100 x 50.
    const bits = 99 | (49 << 14)
    expect(imageDimensions(riff('VP8L', [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff]), 'image/webp')).toEqual({ width: 100, height: 50 })
  })
  test('truncated or malformed headers give null', () => {
    expect(imageDimensions(new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg')).toBeNull()
    expect(imageDimensions(new Uint8Array(10), 'image/png')).toBeNull()
    expect(imageDimensions(new Uint8Array(40), 'image/webp')).toBeNull()
  })
})

describe('parseSiteImage', () => {
  const hero = { url: own('hero'), width: 2400, height: 1200, alt: 'Potter at the wheel', variants: [{ url: own('hero-900'), width: 900 }, { url: own('hero-1400'), width: 1400 }] }
  test('accepts an own upload with its sizes', () => {
    const r = parseSiteImage('home.sellerInvite', hero, rules, new Date('2026-12-03T00:00:00.000Z'))
    expect(r.details).toEqual([])
    expect(r.image).toEqual({ ...hero, updatedAt: '2026-12-03T00:00:00.000Z' })
  })
  test.each([
    [{ ...hero, url: 'https://evil.example/a.jpg' }, 'url'],
    [{ ...hero, width: 600 }, 'url'],
    [{ ...hero, width: undefined }, 'url'],
    [{ ...hero, alt: 'x'.repeat(201) }, 'alt'],
    [{ ...hero, variants: [{ url: own('a'), width: 2400 }] }, 'variants'],
    [{ ...hero, variants: [{ url: 'https://evil.example/a.jpg', width: 900 }] }, 'variants'],
    [{ ...hero, variants: 'nope' }, 'variants'],
  ])('refuses %p (%s)', (body, field) => {
    const r = parseSiteImage('home.sellerInvite', body, rules)
    expect(r.image).toBeNull(); expect(r.details.map((d) => d.field)).toContain(field)
  })
  test('an image wider than 2400 px is refused (the admin uploader resizes to that)', () => {
    expect(parseSiteImage('home.sellerInvite', { ...hero, width: 4000, height: 2000 }, rules).details.map((d) => d.field)).toContain('url')
  })
  test('the site logo needs a description and shows the built-in logo until one is uploaded', () => {
    const logo = { url: own('logo'), width: 1200, height: 245, alt: '', variants: [] }
    expect(parseSiteImage('site.logo', logo, rules).details.map((d) => d.field)).toContain('alt')
    expect(parseSiteImage('site.logo', { ...logo, alt: 'VoxBooths' }, rules).details).toEqual([])
    expect(siteImage({}, 'site.logo')).toMatchObject({ src: '/images/voxbooths-logo-header.png', alt: 'VoxBooths by Voxlumedia', replaced: false })
  })
  test('the hero photo needs a description and a wide upload', () => {
    const photo = { url: own('hero'), width: 1600, height: 900, alt: '', variants: [] }
    expect(parseSiteImage('home.hero', photo, rules).details.map((d) => d.field)).toContain('alt')
    expect(parseSiteImage('home.hero', { ...photo, alt: 'Makers at a market' }, rules).details).toEqual([])
  })
  test('hero photo 2 is its own slot with the same rules as photo 1', () => {
    const photo = { url: own('hero2'), width: 1600, height: 900, alt: 'Shoppers at a market', variants: [] }
    expect(parseSiteImage('home.hero2', photo, rules).details).toEqual([])
    expect(parseSiteImage('home.hero2', { ...photo, alt: '' }, rules).details.map((d) => d.field)).toContain('alt')
    expect(parseSiteImage('home.hero2', { ...photo, width: 1000, height: 562 }, rules).details.length).toBeGreaterThan(0)
  })
  test('unknown slot', () => { expect(parseSiteImage('home.nope', hero, rules).details[0]!.field).toBe('key') })
})

describe('siteImage (what the website shows)', () => {
  test('falls back to the built-in default', () => {
    expect(siteImage({}, 'home.sellerInvite')).toMatchObject({ src: '/images/placeholders/sell-band-maker.jpg', replaced: false })
    expect(siteImage(null, 'home.hero')).toMatchObject({ src: '/images/hero/winter-makers-bazaar.webp', replaced: false })
    expect(siteImage(null, 'home.hero2')).toMatchObject({ src: '/images/hero/handmade-local-market.webp', replaced: false })
  })
  test('uses the uploaded image and builds srcSet narrowest first', () => {
    const shown = siteImage({ 'home.sellerInvite': { url: own('h'), width: 2400, height: 1200, alt: 'A', variants: [{ url: own('h14'), width: 1400 }, { url: own('h9'), width: 900 }], updatedAt: '' } }, 'home.sellerInvite')
    expect(shown).toEqual({ src: own('h'), srcSet: `${own('h9')} 900w, ${own('h14')} 1400w, ${own('h')} 2400w`, alt: 'A', replaced: true })
  })
  test('every slot has a unique key and a usable default', () => {
    expect(new Set(SITE_IMAGE_SLOTS.map((s) => s.key)).size).toBe(SITE_IMAGE_SLOTS.length)
    for (const s of SITE_IMAGE_SLOTS) expect(s.minWidth).toBeGreaterThan(0)
  })
})

describe('parseListingImages', () => {
  test('keeps order, removes duplicates and allows photos already on the listing', () => {
    expect(parseListingImages([own('b'), 'https://old.example/a.jpg', own('b')], ['https://old.example/a.jpg'], rules)).toEqual({ images: [own('b'), 'https://old.example/a.jpg'], details: [] })
  })
  test('never leaves a listing without a photo', () => { expect(parseListingImages([], [own('a')], rules).details[0]!.message).toMatch(/at least one photo/) })
  test('at most 8', () => { expect(parseListingImages(Array.from({ length: 9 }, (_, i) => own(String(i))), [], rules).details).toHaveLength(1) })
  test('refuses outside links', () => { expect(parseListingImages(['https://evil.example/a.jpg'], [], rules).details[0]!.field).toBe('images') })
})

describe('parseOptionalImage', () => {
  test('undefined leaves it, empty clears it, own upload or current value is accepted', () => {
    expect(parseOptionalImage('cover', undefined, 'x', rules)).toEqual({ details: [] })
    expect(parseOptionalImage('cover', '', 'x', rules)).toEqual({ value: '', details: [] })
    expect(parseOptionalImage('cover', 'x', 'x', rules)).toEqual({ value: 'x', details: [] })
    expect(parseOptionalImage('cover', own('c'), 'x', rules)).toEqual({ value: own('c'), details: [] })
    expect(parseOptionalImage('cover', 'https://evil.example/c.jpg', 'x', rules).details[0]!.field).toBe('cover')
    expect(parseOptionalImage('cover', 42, 'x', rules).details).toHaveLength(1)
  })
})
