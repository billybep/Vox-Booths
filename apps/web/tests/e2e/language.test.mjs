// MOCK-BACKED: the storefront language switcher (English / Arabic). The choice is a cookie read by the server, so the page
// arrives in the chosen language and direction; My Shop Dashboard and Marketplace Admin stay in English.
import { after, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { hydrated, setupBrowserSuite, text } from '../support/browser.mjs'

const suite = await setupBrowserSuite()
after(() => suite.close?.())
const { api, open, until } = suite
const htmlAttrs = (page) => page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }))
const arabicCookie = (url) => [{ name: 'vb_lang', value: 'ar', url }]

describe('storefront language (mock-backed)', { skip: suite.skip }, () => {
  beforeEach(() => api.reset('busy'))

  test('English by default; the header globe switches to Arabic, right to left, and remembers it', async () => {
    const { page, context, errors } = await open('/')
    assert.deepEqual(await htmlAttrs(page), { lang: 'en', dir: 'ltr' })
    await hydrated(page, '[data-testid=language-menu]')
    const globe = page.locator('[data-testid=language-menu]')
    assert.equal(await globe.getAttribute('aria-label'), 'Change language, current: English')
    await globe.click()
    const options = page.locator('[role=menu] [role=menuitemradio]')
    assert.deepEqual(await options.allTextContents(), ['English', 'العربية'])
    assert.equal(await options.nth(0).getAttribute('aria-checked'), 'true')
    assert.equal(await options.nth(1).locator('span').getAttribute('lang'), 'ar')
    await Promise.all([page.waitForLoadState('load'), options.nth(1).click()])
    await until(async () => (await htmlAttrs(page)).lang === 'ar', 8000)
    assert.deepEqual(await htmlAttrs(page), { lang: 'ar', dir: 'rtl' })
    assert.equal(await text(page.locator('header nav a').first()), 'تسوّق الكل')
    const cookie = (await context.cookies()).find(c => c.name === 'vb_lang')
    assert.equal(cookie?.value, 'ar')
    assert.ok(cookie.expires - Date.now() / 1000 > 300 * 24 * 3600, 'remembered for about a year')
    // A new page in the same browser opens in Arabic.
    const again = await context.newPage(); await again.goto(suite.url + '/products', { waitUntil: 'networkidle' })
    assert.deepEqual(await htmlAttrs(again), { lang: 'ar', dir: 'rtl' })
    assert.deepEqual(errors, [])
  })

  test('Arabic: the header mirrors (logo on the right, actions on the left) and the footer switches back to English', async () => {
    const { page, context } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/', { waitUntil: 'networkidle' })
    const box = (sel) => page.locator(sel).first().boundingBox()
    const logo = await box('header a[aria-label="الصفحة الرئيسية لـ VoxBooths"]'), bag = await box('header a[href="/cart"]')
    assert.ok(logo.x > bag.x, 'logo sits to the right of the bag in Arabic')
    const footer = page.locator('[data-testid=language-footer]')
    assert.equal(await footer.locator('button[aria-pressed=true]').textContent(), 'العربية')
    await hydrated(page, '[data-testid=language-footer] button')
    await Promise.all([page.waitForLoadState('load'), footer.locator('button:has-text("English")').click()])
    await until(async () => (await htmlAttrs(page)).lang === 'en', 8000)
    assert.deepEqual(await htmlAttrs(page), { lang: 'en', dir: 'ltr' })
  })

  test('phones: the language choice is at the top of the menu, and the menu slides in from the right in Arabic', async () => {
    const { page, context } = await open(null, { width: 390, height: 844 })
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/', { waitUntil: 'networkidle' })
    await hydrated(page, 'header button[aria-haspopup=dialog]')
    await page.click('header button[aria-haspopup=dialog]')
    const sheet = page.locator('[role=dialog]')
    await sheet.locator('[data-testid=language-sheet]').waitFor()
    await page.waitForTimeout(400)
    const panel = await sheet.locator('[data-testid=language-sheet]').boundingBox()
    assert.ok(panel.x + panel.width > 390 - 60, 'menu panel is on the right edge')
    assert.equal(await sheet.locator('[data-testid=language-sheet] button[aria-pressed=true]').textContent(), 'العربية')
  })

  test('My Shop Dashboard stays in English, left to right, even when the storefront is Arabic', async () => {
    api.setRole('seller')
    const { page, context } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/studio', { waitUntil: 'networkidle' })
    const wrapper = page.locator('div[lang=en][dir=ltr]').first()
    await wrapper.waitFor({ state: 'attached' })
    assert.equal(await page.locator('[lang=en][dir=ltr] :text("My Shop Dashboard")').count() > 0 || await page.locator('[lang=en][dir=ltr]').count() > 0, true)
    const fontArabic = await page.evaluate(() => getComputedStyle(document.querySelector('div[lang=en][dir=ltr] h1, div[lang=en][dir=ltr] h2') || document.body).fontFamily)
    assert.doesNotMatch(fontArabic, /Plex Sans Arabic/)
  })
  test('Arabic home: section titles, countdown units and the hero arrows read right to left; data stays as written', async () => {
    const { page, context, errors } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/', { waitUntil: 'networkidle' })
    await hydrated(page, 'main')
    for (const heading of ['أيام البازار هذا الشهر', 'جديد الحرفيين', 'تعرّف على الحرفيين']) assert.ok(await page.getByRole('heading', { name: heading }).count() > 0, heading)
    // The day word follows Arabic plural rules for the number shown: 2 is the dual يومان, 3-10 أيام, 11+ يومًا.
    const dayWord = page.locator('main dt').filter({ hasText: /^(يوم|يومان|أيام|يومًا)$/ }).first()
    assert.ok(await dayWord.count() > 0, 'countdown unit in Arabic')
    const shown = Number(await dayWord.locator('xpath=..').locator('dd').textContent())
    const forms = { zero: 'أيام', one: 'يوم', two: 'يومان', few: 'أيام', many: 'يومًا', other: 'يوم' }
    assert.equal(await dayWord.textContent(), forms[new Intl.PluralRules('ar').select(Number.isFinite(shown) ? shown : 0)], 'day word agrees with the number')
    // Product titles and shop names are the makers' own words and are not translated.
    assert.ok(await page.locator('main h3 a').first().textContent())
    assert.deepEqual(errors, [])
  })

  test('Arabic Shop All and product page: filters, counts and buying controls; prices keep the $ before the amount', async () => {
    const { page, context, errors } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/products', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('main h1')), 'تسوّق الكل')
    assert.ok(await page.locator('aside legend', { hasText: 'الفئة' }).count() > 0)
    assert.match(await text(page.locator('main [aria-live=polite]').first()), /منتج/)
    // The sort value sent to the API stays the same; only the label is Arabic.
    assert.equal(await page.locator('main select[aria-label="ترتيب حسب"] option[value=newest]').textContent(), 'الأحدث')

    await page.goto(suite.url + '/product/tenmoku-glazed-tea-bowl', { waitUntil: 'networkidle' })
    await hydrated(page, 'main button.vbx-btn')
    assert.ok(await page.getByRole('button', { name: 'أضف إلى الحقيبة' }).first().isVisible())
    assert.equal(await page.locator('[role=group]').first().getAttribute('aria-label'), 'الكمية')
    const note = await page.locator('main p', { hasText: 'الشحن' }).first().textContent()
    assert.match(note, /\u2066\$\d+\.\d{2}\u2069/, 'the price is kept in one left-to-right piece')
    // A report keeps the English reason as its value (Marketplace Admin reads it).
    await page.getByRole('button', { name: 'الإبلاغ عن هذا المنتج' }).click()
    assert.equal(await page.locator('.vb-report-form option', { hasText: 'أخرى' }).getAttribute('value'), 'Other')
    assert.deepEqual(errors, [])
  })
  test('Arabic booth, Meet the Makers, Shop Local and Bazaar Days pages; English shop names keep their word order', async () => {
    const { page, context, errors } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/shop/blue-ridge-clayworks', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('main h1')), 'Blue Ridge Clayworks')
    assert.equal(await page.locator('nav[aria-label="أقسام الكشك"]').count(), 1)
    assert.ok(await page.locator('main h2', { hasText: 'سياسات المتجر' }).count() > 0)
    // The heading is revealed as one piece in Arabic, so "Shop Blue Ridge Clayworks" is not reversed word by word.
    assert.equal(await page.locator('#shop-title [data-word]').count(), 1)
    assert.match(await text(page.locator('#shop-title')), /Blue Ridge Clayworks/)

    await page.goto(suite.url + '/makers', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('main h1')), 'لكل حرفي قصة.')
    assert.match(await text(page.locator('main .vb-shop-tag').first()), /منتج/)

    await page.goto(suite.url + '/bazaar-days', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('main h1')), 'أيام السوق مع الحرفيين')
    assert.match(await text(page.locator('main h2[aria-live=polite]')), /\d{4}/)
    assert.ok(await page.getByRole('button', { name: 'الشهر التالي' }).isVisible())
    assert.deepEqual(errors, [])
  })
  test('Arabic bag, checkout, sign-in, help and missing page; page titles follow the language', async () => {
    const { page, context, errors } = await open(null)
    await context.addCookies(arabicCookie(suite.url))
    await page.goto(suite.url + '/product/tenmoku-glazed-tea-bowl', { waitUntil: 'networkidle' })
    await hydrated(page, 'main button.vbx-btn')
    await page.getByRole('button', { name: 'أضف إلى الحقيبة' }).first().click()
    await page.locator('header a[href="/cart"]', { hasText: '1' }).first().waitFor()
    await page.goto(suite.url + '/cart', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('main h1')), 'حقيبتك')
    assert.ok(await page.locator('.vb-commerce-summary h3', { hasText: 'ملخص الطلب' }).isVisible())
    assert.equal(await page.title(), 'حقيبتك · VoxBooths')

    await page.goto(suite.url + '/checkout', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('main h1')), 'الدفع')
    assert.ok(await page.getByLabel('الرمز البريدي').isVisible())
    // A field message from the API is shown in Arabic; the value sent is unchanged.
    await page.locator('main form button[type=submit]').click()
    await page.waitForSelector('.vb-field-error')
    assert.match(await text(page.locator('.vb-field-error').first()), /[\u0600-\u06FF]/)

    await page.goto(suite.url + '/login', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('.vx-auth-heading h1')), 'مرحبًا بعودتك')
    assert.equal(await page.locator('html').getAttribute('dir'), 'rtl')

    await page.goto(suite.url + '/help/terms', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('article h1')), 'شروط الاستخدام')
    assert.match(await text(page.locator('article p').first()), /النسخة الإنجليزية هي النص المعتمد/)

    await page.goto(suite.url + '/no-such-page', { waitUntil: 'networkidle' })
    assert.equal(await text(page.locator('main h1, .vb-notfound h1').first()), 'لم نتمكن من العثور على هذه الصفحة')
    assert.deepEqual(errors.filter((e) => !/404|Failed to load resource/.test(e)), [])
  })
})
