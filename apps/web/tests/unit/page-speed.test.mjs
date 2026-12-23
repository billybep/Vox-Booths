// Page speed: self-hosted fonts, right-sized brand images and CDN caching of the public storefront pages.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const web = (p) => new URL('../../' + p, import.meta.url)
const read = (p) => readFileSync(web(p), 'utf8')

test('no font is loaded from Google: the render-blocking stylesheet is gone', () => {
  assert.doesNotMatch(read('app/layout.tsx'), /fonts\.(googleapis|gstatic)\.com/)
  assert.match(read('app/globals.css'), /@import "\.\.\/src\/fonts\.css";/)
})

test('every self-hosted font file exists, keeps the family names the CSS uses, and swaps in', () => {
  const css = read('src/fonts.css')
  const faces = [...css.matchAll(/@font-face \{([^}]*)\}/g)].map((m) => m[1])
  assert.ok(faces.length >= 8)
  for (const face of faces) {
    assert.match(face, /font-display: swap/)
    assert.match(face, /unicode-range: /)
    const file = face.match(/url\('\/fonts\/([^']+)'\)/)[1]
    assert.ok(existsSync(web('public/fonts/' + file)), file)
  }
  for (const family of ['Inter', 'Fraunces', 'IBM Plex Sans Arabic']) assert.ok(faces.some((f) => f.includes(`font-family: '${family}'`)), family)
  assert.ok(existsSync(web('public/fonts/LICENSE.txt')), 'the Open Font License note ships with the files')
})

test('the two Latin fonts are preloaded and exist', () => {
  const layout = read('app/layout.tsx')
  for (const file of ['inter-latin-wght-normal.woff2', 'fraunces-latin-opsz-normal.woff2']) {
    assert.match(layout, new RegExp(`rel="preload" href="/fonts/${file.replace('.', '\\.')}" as="font" type="font/woff2" crossOrigin=""`))
    assert.ok(existsSync(web('public/fonts/' + file)))
  }
})

test('the header logo and mark offer small files for 1x screens', () => {
  for (const f of ['voxbooths-logo-header-240.webp', 'voxbooths-logo-header-dark-240.webp', 'voxbooths-mark-96.webp']) assert.ok(existsSync(web('public/images/' + f)), f)
  const layout = read('src/components/Layout.tsx')
  assert.match(layout, /voxbooths-logo-header-240\.webp 240w, \/images\/voxbooths-logo-header\.webp 480w/)
  assert.match(layout, /voxbooths-mark-96\.webp 96w/)
})

test('the hero photo asks for the width it is shown at, not the whole screen', () => {
  assert.match(read('src/home/NextBazaarDayHero.tsx'), /sizes="\(min-width: 1024px\) 76vw, \(min-width: 640px\) 70vw, 100vw"/)
})

test('only public storefront pages may be cached by the CDN, one copy per language', async () => {
  const { default: config } = await import(web('next.config.mjs'))
  const rules = await config.headers()
  const cached = rules.filter((r) => r.headers.some((h) => h.key === 'Netlify-CDN-Cache-Control'))
  const sources = cached.map((r) => r.source)
  for (const page of ['/', '/products', '/product/:slug', '/shop/:slug', '/makers', '/local', '/bazaar-days', '/bazaar-days/:slug']) assert.ok(sources.includes(page), page)
  for (const r of cached) assert.ok(r.headers.some((h) => h.key === 'Netlify-Vary' && h.value === 'cookie=vb_lang'), r.source)
  // Personal or signed-in pages must never be served from a shared cache.
  const privateish = /^\/(account|cart|checkout|orders|login|register|forgot|reset|studio|admin|staff|api|uploads)/
  for (const s of sources) assert.doesNotMatch(s, privateish, s)
  assert.ok(!sources.includes('/:path*'), 'never a catch-all')
})
