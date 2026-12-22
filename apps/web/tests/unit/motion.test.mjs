import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8')

test('Lenis smooth scroll is gone: native scrolling everywhere', () => {
  assert.ok(!JSON.parse(read('package.json')).dependencies.lenis, 'lenis is not a dependency')
  assert.ok(!existsSync(new URL('../../src/motion/SmoothScroll.tsx', import.meta.url)))
  assert.doesNotMatch(read('src/components/Chrome.tsx'), /SmoothScroll/)
  assert.doesNotMatch(read('app/globals.css'), /\.lenis/)
})

test('page transitions: link clicks and navigate() go through pageTransition, with a fallback and reduced motion respected', () => {
  const vt = read('src/motion/pageTransition.ts')
  assert.match(vt, /if \(!doc\.startViewTransition \|\| reducedMotion\(\)\) \{ go\(\); return \}/, 'no API or reduced motion: plain navigation')
  assert.match(vt, /MAX_WAIT_MS = \d+/, 'a slow page never freezes the transition')
  assert.match(read('src/components/Providers.tsx'), /pageTransition\(\(\) => router\.push\(href\), cardPhotoFor\(a\)\)/)
  assert.match(read('src/lib/router.js'), /pageTransition\(\(\) => routerRef\.push\(path\)\)/)
  const css = read('app/globals.css')
  for (const rule of ['::view-transition-old(root)', '::view-transition-new(root)', '::view-transition-group(vb-product-photo)']) assert.ok(css.includes(rule), rule)
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*::view-transition-group\(\*\), ::view-transition-old\(\*\), ::view-transition-new\(\*\) \{ animation: none !important; \}/)
  const layout = read('src/components/Layout.tsx')
  assert.ok(layout.includes('[view-transition-name:vb-header]') && layout.includes('[view-transition-name:vb-tabbar]'), 'header and tab bar stay put')
  assert.equal((read('src/views/Product.tsx').match(/data-vt-photo=/g) || []).length, 2, 'phone and desktop gallery photos are landing targets')
})

test('add to bag: header bag bumps, count pops, button shows a short "Added" tick in both languages', () => {
  const layout = read('src/components/Layout.tsx')
  assert.match(layout, /const bagBump = useBump\(count, bagReady\)/, 'never bumps while the saved bag loads')
  assert.match(layout, /'vb-bump inline-flex'/)
  assert.match(layout, /<CountBadge value=\{count\} pop=\{bagBump\} \/>/)
  assert.equal((read('src/views/Product.tsx').match(/t\('product\.addedShort'\)/g) || []).length, 2)
  assert.match(read('src/i18n/en.ts'), /'product\.addedShort': 'Added'/)
  assert.match(read('src/i18n/ar.ts'), /'product\.addedShort': '/)
  const css = read('app/globals.css')
  assert.match(css, /@keyframes vb-bump/)
  assert.match(css, /@keyframes vb-pop/)
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.vb-bump, \.vb-pop \{ animation: none; \} \}/)
})
