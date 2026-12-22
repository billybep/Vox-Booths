// Generates every brand image from ONE master file: public/images/voxbooths-logo.png (the VoxBooths by Voxlumedia
// logo, transparent PNG, 2000x501). Outputs: WebP and header/email-sized logos, the square "V" mark, the favicon,
// the web app manifest icons, the Apple touch icon and the Open Graph / Twitter link-preview images.
// No external service: the PNG is drawn and re-encoded by a local Chrome through playwright-core. Re-run after
// replacing the master (and adjust MARK if the new artwork moves the "V"):
//   node scripts/generate-pwa-icons.mjs          (Chrome from VB_CHROME_PATH, the Windows default path, or the "chrome" channel)
//   node scripts/generate-pwa-icons.mjs --only=splash   (only the iPhone/iPad launch screens in public/splash/)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SPLASH_DEVICES, splashFile } from '../src/lib/splashScreens.mjs'

const WEB = fileURLToPath(new URL('..', import.meta.url))
const MASTER = join(WEB, 'public', 'images', 'voxbooths-logo.png')
const master = readFileSync(MASTER)
const W = master.readUInt32BE(16), H = master.readUInt32BE(20)
// The "V" mark inside the master, in master pixels: everything left of the transparent gap before the wordmark.
const MARK = { x: 0, y: 0, w: Math.round(W * 0.273), h: H }

// Each job draws onto a canvas: [file, width, height, type, draw spec]. Specs are run in the page (see render below).
// bg: tile colour or null (transparent). src: 'logo' or 'mark'. fit: share of the shorter side the artwork fills.
const LOGO_W = (w) => [w, Math.round(w * H / W)]
const JOBS = [
  ['public/images/voxbooths-logo.webp', ...LOGO_W(W), 'image/webp', { src: 'logo', fit: 1 }],
  ['public/images/voxbooths-logo-header.webp', ...LOGO_W(480), 'image/webp', { src: 'logo', fit: 1 }],  // 2x the 224 px header
  ['public/images/voxbooths-logo-header-240.webp', ...LOGO_W(240), 'image/webp', { src: 'logo', fit: 1 }],  // 1x screens (srcset)
  ['public/images/voxbooths-logo-header.png', ...LOGO_W(480), 'image/png', { src: 'logo', fit: 1 }],
  ['public/images/voxbooths-logo-email.png', ...LOGO_W(360), 'image/png', { src: 'logo', fit: 1 }],    // 2x 180 px; PNG for mail clients
  ['public/images/voxbooths-mark.png', 256, 256, 'image/png', { src: 'mark', fit: 1 }],
  ['public/images/voxbooths-mark.webp', 256, 256, 'image/webp', { src: 'mark', fit: 1 }],
  ['public/images/voxbooths-mark-96.webp', 96, 96, 'image/webp', { src: 'mark', fit: 1 }],              // 2x the 44 px header mark
  ['app/icon.png', 192, 192, 'image/png', { src: 'mark', fit: 0.94 }],
  ['public/icons/icon-192.png', 192, 192, 'image/png', { src: 'mark', fit: 0.78, bg: '#FFFFFF', radius: 0.22 }],
  ['public/icons/icon-512.png', 512, 512, 'image/png', { src: 'mark', fit: 0.78, bg: '#FFFFFF', radius: 0.22 }],
  // Maskable: full-bleed white, the mark inside the central 80% safe zone with margin to spare.
  ['public/icons/maskable-512.png', 512, 512, 'image/png', { src: 'mark', fit: 0.6, bg: '#FFFFFF' }],
  ['app/apple-icon.png', 180, 180, 'image/png', { src: 'mark', fit: 0.72, bg: '#FFFFFF' }],          // iOS applies its own mask
  [null, 32, 32, 'image/png', { src: 'mark', fit: 1 }],                                              // favicon.ico only
  [null, 48, 48, 'image/png', { src: 'mark', fit: 1 }],
  ['app/opengraph-image.png', 1200, 630, 'image/png', { src: 'logo', fit: 0.78, bg: '#FFFFFF', tagline: true }],
  ['app/twitter-image.png', 1200, 630, 'image/png', { src: 'logo', fit: 0.78, bg: '#FFFFFF', tagline: true }],
]
// Launch screens: the full logo, 56% of the screen width (at most 40% of the height on iPad), on white like the header.
const SPLASH = SPLASH_DEVICES.map(([w, h, r]) => ['public' + splashFile(w, h, r), w * r, h * r, 'image/png', { src: 'logo', fit: w >= 700 ? 0.4 : 0.56, bg: '#FFFFFF' }])
const ONLY_SPLASH = process.argv.includes('--only=splash')
const JOBS_TO_RUN = ONLY_SPLASH ? SPLASH : [...JOBS, ...SPLASH]

const pw = await import('playwright-core')
const executablePath = process.env.VB_CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium'].find((p) => existsSync(p))
const browser = await pw.chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' })
const rendered = {}
try {
  const page = await browser.newPage()
  await page.setContent(`<!doctype html><img id="m" src="data:image/png;base64,${master.toString('base64')}">`)
  await page.locator('#m').evaluate((img) => img.decode())
  for (const [file, w, h, type, spec] of JOBS_TO_RUN) {
    const dataUrl = await page.evaluate(({ w, h, type, spec, MARK }) => {
      const img = document.getElementById('m'), c = document.createElement('canvas'); c.width = w; c.height = h
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'
      if (spec.bg) { const r = Math.min(w, h) * (spec.radius || 0); g.fillStyle = spec.bg; g.beginPath(); g.roundRect(0, 0, w, h, r); g.fill() }
      const [sx, sy, sw, sh] = spec.src === 'mark' ? [MARK.x, MARK.y, MARK.w, MARK.h] : [0, 0, img.naturalWidth, img.naturalHeight]
      const boxW = w * spec.fit, boxH = (spec.tagline ? h * 0.55 : h) * (spec.tagline ? 1 : spec.fit)
      const s = Math.min(boxW / sw, boxH / sh), dw = sw * s, dh = sh * s
      const dy = spec.tagline ? h * 0.36 - dh / 2 : (h - dh) / 2
      g.drawImage(img, sx, sy, sw, sh, (w - dw) / 2, dy, dw, dh)
      if (spec.tagline) {
        g.fillStyle = '#142033'; g.textAlign = 'center'; g.font = '600 40px Inter, Arial, sans-serif'
        g.fillText('Your Business. Your Booth. Your Marketplace.', w / 2, h * 0.78)
        g.fillStyle = '#1B63E0'; g.fillRect(w / 2 - 60, h * 0.86, 120, 6)
      }
      return c.toDataURL(type, 0.9)
    }, { w, h, type, spec, MARK })
    const buf = Buffer.from(dataUrl.split(',')[1], 'base64')
    if (w === h && !file) rendered[w] = buf
    if (!file) continue
    const target = join(WEB, file)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, buf)
    console.log(`${file} ${w}x${h}`)
  }
} finally { await browser.close() }

if (ONLY_SPLASH) process.exit(0)

// app/favicon.ico for browsers and crawlers that ask for /favicon.ico: PNG-in-ICO with the 32 and 48 px renders.
const images = [[32, rendered[32]], [48, rendered[48]]]
const header = Buffer.alloc(6 + 16 * images.length)
header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4)
let offset = header.length
images.forEach(([size, png], i) => {
  const e = 6 + 16 * i
  header.writeUInt8(size, e); header.writeUInt8(size, e + 1); header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6)
  header.writeUInt32LE(png.length, e + 8); header.writeUInt32LE(offset, e + 12); offset += png.length
})
writeFileSync(join(WEB, 'app', 'favicon.ico'), Buffer.concat([header, ...images.map(([, png]) => png)]))
console.log('app/favicon.ico 32+48')
