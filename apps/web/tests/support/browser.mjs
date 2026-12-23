// Harness for the mock-backed browser tests (tests/e2e). It drives the real production build of apps/web against the
// in-memory fixture API, so these tests check the frontend's behaviour, not the backend's. See tests/README.md.
//
// Requirements (otherwise every e2e suite is skipped with the reason):
// - The e2e production build of apps/web: `pnpm build:e2e` (scripts/build-e2e.mjs). It leaves API_URL unset, so the
//   build bakes the /api rewrite to http://localhost:4000, and sets a fake Stripe publishable key so checkout takes its
//   "payments configured" path (the suites stub window.Stripe). A plain `pnpm build` is refused with that reason,
//   also in offline mode (VB_OFFLINE_BROWSER=1).
// - Port 4000 free for the fixture API.
// - playwright-core: installed in the repo, or its package folder given as VB_PLAYWRIGHT_PATH.
// - Chrome: VB_CHROME_PATH, or the default Windows install path, or Playwright's "chrome" channel.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startFixtureApi } from './fixture-api/server.mjs'

const WEB_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const FIXTURE_PORT = 4000
const WEB_URL = (process.env.VB_WEB_URL || 'http://127.0.0.1:3100').replace(/\/$/, '')

async function loadPlaywright() {
  const dir = process.env.VB_PLAYWRIGHT_PATH
  try { return dir ? await import(pathToFileURL(join(dir, 'index.mjs')).href) : await import('playwright-core') } catch { return null }
}
const reachable = async (url) => { try { await fetch(url, { signal: AbortSignal.timeout(1500) }); return true } catch { return false } }
function buildProblem() {
  if (!existsSync(join(WEB_ROOT, '.next', 'BUILD_ID'))) return 'no production build: run `pnpm build:e2e` in apps/web first'
  if (!existsSync(join(WEB_ROOT, '.next', 'E2E_BUILD.json'))) return 'not an e2e build: run `pnpm build:e2e` in apps/web (a plain `pnpm build` has no Stripe placeholder key, so checkout cannot reach its payment step)'
  if (process.env.VB_OFFLINE_BROWSER === '1') return null // requests are bridged directly to the isolated fixture below
  try {
    const manifest = JSON.parse(readFileSync(join(WEB_ROOT, '.next', 'routes-manifest.json'), 'utf8'))
    const rw = manifest.rewrites
    const rewrites = Array.isArray(rw) ? rw : [...(rw?.beforeFiles || []), ...(rw?.afterFiles || []), ...(rw?.fallback || [])]
    const api = rewrites.find((r) => r.source?.startsWith('/api/'))
    if (api && !api.destination.startsWith(`http://localhost:${FIXTURE_PORT}/`)) return `the build proxies /api to ${api.destination}; rebuild with API_URL unset so it targets the fixture on localhost:${FIXTURE_PORT}`
  } catch { /* older manifest layout: assume the default */ }
  return null
}

/**
 * Sets up one e2e suite. Returns { skip } when a prerequisite is missing; otherwise { api, open, close, url }.
 * `open(path, options)` gives a fresh browser context (own cookies and storage) and page.
 */
export async function setupBrowserSuite() {
  const offline = process.env.VB_OFFLINE_BROWSER === '1'
  let webUrl = WEB_URL
  if (offline) {
    const port = await new Promise((resolve, reject) => {
      const server = createServer(); server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(error => error ? reject(error) : resolve(port)) })
    })
    webUrl = `http://127.0.0.1:${port}`
  }
  const pw = await loadPlaywright()
  if (!pw) return { skip: 'playwright-core is not available: install it, or set VB_PLAYWRIGHT_PATH to its package folder' }
  const problem = buildProblem()
  if (problem && !(await reachable(webUrl))) return { skip: problem }

  const api = startFixtureApi({ port: offline ? 0 : FIXTURE_PORT })
  try { await api.ready } catch (e) { await api.close(); return { skip: `fixture API could not listen (${e.code})` } }

  let web = null
  if (!(await reachable(webUrl))) {
    const next = createRequire(join(WEB_ROOT, 'package.json')).resolve('next/dist/bin/next')
    const { hostname, port } = new URL(webUrl)
    web = spawn(process.execPath, [next, 'start', '-H', hostname, '-p', port], { cwd: WEB_ROOT, env: { ...process.env, API_URL: api.url }, windowsHide: true, stdio: 'ignore' })
    for (let i = 0; i < 60 && !(await reachable(webUrl)); i++) await new Promise((r) => setTimeout(r, 500))
    if (!(await reachable(webUrl))) { web.kill(); await api.close(); return { skip: 'could not start the local web fixture' } }
  }

  const executablePath = process.env.VB_CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => existsSync(p))
  const browser = await pw.chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' })
  const contexts = []

  async function open(path, { width = 1440, height = 900, storage, colorScheme } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 768, hasTouch: width < 1024, ...(colorScheme ? { colorScheme } : {}) })
    contexts.push(context)
    if (offline) await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (![new URL(webUrl).origin, new URL(api.url).origin].includes(url.origin)) return route.abort('blockedbyclient')
      if (url.pathname.startsWith('/api/')) {
        const response = await route.fetch({ url: api.url + url.pathname + url.search, maxRedirects: 0 })
        return route.fulfill({ response })
      }
      return route.continue()
    })
    if (storage) await context.addInitScript((items) => { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, JSON.stringify(v)) }, storage)
    const page = await context.newPage(), errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    if (path) { await page.goto(webUrl + path, { waitUntil: 'networkidle' }); await page.waitForTimeout(300) }
    return { context, page, errors }
  }

  return {
    api, open, url: webUrl,
    /** Waits until fn() is truthy (polling), for UI that updates after a request. */
    until: async (fn, timeout = 5000) => { const end = Date.now() + timeout; let v; while (!(v = await fn()) && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return v },
    close: async () => {
      for (const c of contexts) await c.close().catch(() => {})
      await browser.close().catch(() => {}); web?.kill(); await api.close()
    },
  }
}

/** Waits until React has hydrated the element (its event handlers are attached), so a click isn't a plain HTML submit. */
export async function hydrated(page, selector) {
  await page.waitForFunction((sel) => { const el = document.querySelector(sel); return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps')) }, selector, { timeout: 10000 })
}

/** Visible text of the first match, whitespace collapsed ('' when absent). */
export const text = async (locator) => ((await locator.first().textContent({ timeout: 2000 }).catch(() => '')) || '').replace(/\s+/g, ' ').trim()
