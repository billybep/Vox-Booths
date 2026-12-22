// MOCK-BACKED: the Next Bazaar Day hero shows two photos (1/2, 2/2) in the same box: they change on their own every
// 6 s with no pause control (held on hover, still automatic after an arrow or swipe, off for reduced motion), buttons on tablet and
// desktop, swipe on phones, no layout shift, both images load. Set VB_HERO_SHOTS=<dir> to also save screenshots.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setupBrowserSuite, hydrated } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const shots = process.env.VB_HERO_SHOTS
const hero = (page) => page.locator('section[aria-labelledby="hero-title"]')
const counter = async (page, scope) => ((await scope.locator('p[aria-live]').filter({ visible: true }).first().textContent()) || '').replace(/\s+/g, '').replace('Photo', '')
const visibleSrc = (page) => page.evaluate(() => [...document.querySelectorAll('section[aria-labelledby="hero-title"] img')].filter((i) => getComputedStyle(i).opacity === '1').map((i) => decodeURIComponent(i.currentSrc || i.src)))
const allLoaded = (page) => page.evaluate(() => [...document.querySelectorAll('section[aria-labelledby="hero-title"] img')].every((i) => i.complete && i.naturalWidth > 0))

describe('hero slides (mock-backed)', { skip: suite.skip }, () => {
  test('desktop: next/previous switch 1/2 ⇄ 2/2 without moving the layout', async () => {
    const { page, errors } = await suite.open('/', { width: 1440, height: 900 })
    await hydrated(page, 'button[aria-label="Next photo"]')
    const box = await hero(page).boundingBox()
    assert.equal(await counter(page, hero(page)), '1/2')
    assert.ok((await visibleSrc(page)).some((s) => s.includes('winter-makers-bazaar')))
    if (shots) await page.screenshot({ path: `${shots}/desktop-1.png` })
    await page.getByRole('button', { name: 'Next photo' }).click(); await page.waitForTimeout(900)
    assert.equal(await counter(page, hero(page)), '2/2')
    assert.ok((await visibleSrc(page)).some((s) => s.includes('handmade-local-market')))
    if (shots) await page.screenshot({ path: `${shots}/desktop-2.png` })
    assert.deepEqual(await hero(page).boundingBox(), box)
    await page.getByRole('button', { name: 'Previous photo' }).click(); await page.waitForTimeout(900)
    assert.equal(await counter(page, hero(page)), '1/2')
    assert.ok(await allLoaded(page)); assert.deepEqual(errors, [])
  })

  test('autoplay: the photos change on their own, keep going after an arrow, and there is no pause control', async () => {
    const { page, errors } = await suite.open('/', { width: 1280, height: 800 })
    await hydrated(page, 'button[aria-label="Next photo"]')
    await page.mouse.move(5, 790) // pointer away from the hero, which holds the photos still
    assert.equal(await counter(page, hero(page)), '1/2')
    assert.equal(await hero(page).getByRole('button', { name: /pause|play/i }).count(), 0)
    assert.equal(await hero(page).locator('p[aria-live]').first().getAttribute('aria-live'), 'off', 'no announcement every 6 s')
    await page.waitForTimeout(7000)
    assert.equal(await counter(page, hero(page)), '2/2')
    await page.waitForTimeout(6500)
    assert.equal(await counter(page, hero(page)), '1/2', 'wraps back to photo 1')
    await page.getByRole('button', { name: 'Next photo' }).click(); await page.mouse.move(5, 790)
    assert.equal(await counter(page, hero(page)), '2/2')
    assert.equal(await hero(page).locator('p[aria-live]').first().getAttribute('aria-live'), 'polite', 'a manual change is announced')
    await page.waitForTimeout(7000)
    assert.equal(await counter(page, hero(page)), '1/2', 'still automatic after the visitor used an arrow')
    assert.deepEqual(errors, [])
  })

  test('autoplay: holds while hovered, and never runs with reduced motion', async () => {
    const { page } = await suite.open('/', { width: 1280, height: 800 })
    await hydrated(page, 'button[aria-label="Next photo"]')
    await hero(page).hover(); await page.waitForTimeout(7000)
    assert.equal(await counter(page, hero(page)), '1/2', 'hover holds the photo')
    await page.emulateMedia({ reducedMotion: 'reduce' }); await page.reload()
    await hydrated(page, 'button[aria-label="Next photo"]')
    await page.mouse.move(5, 790); await page.waitForTimeout(7000)
    assert.equal(await counter(page, hero(page)), '1/2')
  })

  test('phone: swipe left/right changes the photo; a vertical swipe does not', async () => {
    const { page, errors } = await suite.open('/', { width: 390, height: 844 })
    await hydrated(page, 'section[aria-labelledby="hero-title"] > div')
    const photo = hero(page).locator('> div').first()
    const b = await photo.boundingBox(), y = b.y + b.height / 2
    const swipe = (x0, y0, x1, y1) => photo.evaluate((el, [x0, y0, x1, y1]) => {
      const t = (x, y) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y })
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [t(x0, y0)], changedTouches: [t(x0, y0)] }))
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [t(x1, y1)] }))
    }, [x0, y0, x1, y1])
    assert.equal(await counter(page, photo), '1/2')
    if (shots) await page.screenshot({ path: `${shots}/phone-1.png` })
    await swipe(300, y, 80, y + 10); await page.waitForTimeout(900)
    assert.equal(await counter(page, photo), '2/2')
    if (shots) await page.screenshot({ path: `${shots}/phone-2.png` })
    await swipe(200, y - 60, 210, y + 80); await page.waitForTimeout(300)
    assert.equal(await counter(page, photo), '2/2')
    await swipe(80, y, 300, y); await page.waitForTimeout(900)
    assert.equal(await counter(page, photo), '1/2')
    assert.ok(await allLoaded(page)); assert.deepEqual(errors, [])
  })
})
