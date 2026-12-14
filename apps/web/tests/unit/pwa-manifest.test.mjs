import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest, { THEME_COLOR } from '../../app/manifest.ts'

const WEB = fileURLToPath(new URL('../../', import.meta.url))
const png = (file) => { const b = readFileSync(join(WEB, file)); return { signature: b.subarray(0, 8).toString('hex'), width: b.readUInt32BE(16), height: b.readUInt32BE(20) } }
const PNG_SIGNATURE = '89504e470d0a1a0a'

describe('web app manifest (installable, push-only service worker)', () => {
  const m = manifest()
  test('identity, start URL and standalone display', () => {
    assert.equal(m.name, 'VoxBooths'); assert.equal(m.short_name, 'VoxBooths')
    assert.equal(m.start_url, '/'); assert.equal(m.scope, '/'); assert.equal(m.display, 'standalone')
  })
  test('theme color is the --vb-blue design token (its light-theme value)', () => {
    const token = /--color-vb-blue:\s*(?:light-dark\()?(#[0-9A-Fa-f]{6})/.exec(readFileSync(join(WEB, 'app/globals.css'), 'utf8'))?.[1]
    assert.equal(THEME_COLOR, token); assert.equal(m.theme_color, token)
  })
  test('every icon exists in public/ as a PNG of the declared size; "any" and "maskable" are both present', () => {
    for (const icon of m.icons) {
      const file = join('public', icon.src)
      assert.ok(existsSync(join(WEB, file)), file)
      const { signature, width, height } = png(file)
      assert.equal(signature, PNG_SIGNATURE, file); assert.equal(`${width}x${height}`, icon.sizes, file); assert.equal(icon.type, 'image/png')
    }
    assert.ok(m.icons.some((i) => i.purpose === 'any' && i.sizes === '192x192'))
    assert.ok(m.icons.some((i) => i.purpose === 'any' && i.sizes === '512x512'))
    assert.ok(m.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'))
  })
  test('the Apple touch icon is a 180 px PNG', () => {
    const { signature, width, height } = png('app/apple-icon.png')
    assert.equal(signature, PNG_SIGNATURE); assert.equal(width, 180); assert.equal(height, 180)
  })
  test('the icons are generated from the logo master (public/images/voxbooths-logo.png), with no external service', () => {
    const script = readFileSync(join(WEB, 'scripts/generate-pwa-icons.mjs'), 'utf8')
    assert.match(script, /'images', 'voxbooths-logo\.png'/)
    assert.ok(existsSync(join(WEB, 'public/images/voxbooths-logo.png')))
    // No URL at all: nothing is fetched.
    assert.deepEqual(script.match(/https?:\/\/[^\s'"`]+/g), null)
    assert.doesNotMatch(script, /\bfetch\(/)
  })
  test('the only service worker is public/sw.js, for push alone (no fetch handler, no caching)', () => {
    const files = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p] })
    assert.deepEqual(files(join(WEB, 'public')).filter((p) => /(^|[\\/])(sw|service-?worker)[^\\/]*\.js$/i.test(p)).map((p) => p.slice(WEB.length).replace(/\\/g, '/')), ['public/sw.js'])
    const sw = readFileSync(join(WEB, 'public/sw.js'), 'utf8')
    assert.doesNotMatch(sw, /addEventListener\(\s*['"]fetch['"]/); assert.doesNotMatch(sw, /\bcaches\b/)
    assert.match(sw, /addEventListener\(\s*['"]push['"]/)
    const sources = [...files(join(WEB, 'src')), ...files(join(WEB, 'app'))].filter((p) => /\.(t|j)sx?$/.test(p))
    assert.deepEqual(sources.filter((p) => readFileSync(p, 'utf8').includes('serviceWorker')).map((p) => p.slice(WEB.length).replace(/\\/g, '/')), ['src/features/push.ts'])
  })
})
