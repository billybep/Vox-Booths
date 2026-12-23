// Photos move to a Cloudflare R2 bucket (docs/MEDIA_STORAGE_R2.md). next/image refuses absolute addresses from hosts
// that next.config.mjs does not list, which would break the home hero and the sell band. The helper resizes same-site
// paths and the configured bucket and passes any other absolute address through unoptimized.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { imageSrcProps, mediaOrigin } from '../../src/lib/mediaImage.ts'

const R2 = 'https://media.voxbooths.example/'
const src = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8')

test('the bucket origin comes from an https address only', () => {
  assert.equal(mediaOrigin(R2), 'https://media.voxbooths.example')
  assert.equal(mediaOrigin('http://media.voxbooths.example'), null)
  assert.equal(mediaOrigin(''), null)
  assert.equal(mediaOrigin('not a url'), null)
})

test('same-site paths and bucket photos are resized; other hosts are shown as they are', () => {
  assert.deepEqual(imageSrcProps('/images/placeholders/sell-band-maker.jpg', R2), { src: '/images/placeholders/sell-band-maker.jpg', unoptimized: false })
  assert.deepEqual(imageSrcProps('https://media.voxbooths.example/shop1/m1.webp', R2), { src: 'https://media.voxbooths.example/shop1/m1.webp', unoptimized: false })
  assert.equal(imageSrcProps('https://voxbooths.com/uploads/m1.webp', R2).unoptimized, true)
  assert.equal(imageSrcProps('//evil.example/x.jpg', R2).unoptimized, true)
  assert.equal(imageSrcProps('https://media.voxbooths.example/m1.webp', '').unoptimized, true, 'without a configured bucket nothing remote is resized')
})

test('next.config lists the bucket host for next/image, and both next/image callers use the helper', () => {
  const config = src('next.config.mjs')
  assert.match(config, /NEXT_PUBLIC_MEDIA_BASE_URL/)
  assert.match(config, /remotePatterns: mediaPatterns/)
  for (const file of ['src/home/NextBazaarDayHero.tsx', 'src/home/SellBand.tsx']) assert.match(src(file), /\{\.\.\.imageSrcProps\(/, file)
})
