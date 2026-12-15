// TEST FIXTURE ONLY: live booths, doorbell and web push in the response shapes of apps/api/src/routes/live.ts
// (migration 0021). Live video and push are OFF by default (enabled: false), like an API without LIVEKIT_* / VAPID_*
// settings; tests switch them on with setLive(). No real LiveKit or push service is contacted: tokens are placeholders.
const ok = (data, meta = {}) => [200, { data, meta }]
const fail = (status, code, message, headers) => [status, { error: { code, message } }, headers]
let state
export function resetLive() { state = { enabled: false, push: false, liveShops: new Map(), rings: [], seq: 0 } }
resetLive()
/** Test hook: { enabled, push, live: { [shopSlug]: title } }. */
export function setLive(opts = {}) {
  if (opts.enabled !== undefined) state.enabled = !!opts.enabled
  if (opts.push !== undefined) state.push = !!opts.push
  for (const [slug, title] of Object.entries(opts.live || {})) state.liveShops.set(slug, { id: 'live_fx_' + slug, title, startedAt: '2026-12-20T15:00:00.000Z' })
}
export const liveRings = () => state.rings

/** findShop(slug) returns an approved shop ({ id, slug, name, ownerId, logo }) or null; sellerShop() the signed-in seller's shop. */
export function handleLive(method, url, user, findShop, sellerShop, now = () => Date.now()) {
  const p = url.pathname
  const unauth = () => fail(401, 'UNAUTHENTICATED', 'Please sign in to continue.')
  let m
  if (p === '/api/push/config' && method === 'GET') return ok({ enabled: state.push, publicKey: state.push ? 'BFixturePublicKeyNotReal' : null })
  if (p === '/api/push/subscription' && (method === 'PUT' || method === 'DELETE')) {
    if (!user) return unauth()
    if (!state.push) return fail(503, 'PUSH_UNAVAILABLE', 'Notifications are not available yet.')
    return ok({ subscribed: method === 'PUT' })
  }
  if (p === '/api/live' && method === 'GET') {
    if (!state.enabled) return ok({ enabled: false, booths: [] })
    const booths = [...state.liveShops.entries()].map(([slug, session]) => { const s = findShop(slug); return s && { shop: { slug: s.slug, name: s.name, logo: s.logo || null, city: s.city, state: s.state }, session } }).filter(Boolean)
    return ok({ enabled: true, booths })
  }
  if ((m = p.match(/^\/api\/shops\/([^/]+)\/live$/)) && method === 'GET') {
    const shop = findShop(decodeURIComponent(m[1])); if (!shop) return fail(404, 'NOT_FOUND', 'Shop not found')
    return ok({ enabled: state.enabled, live: state.enabled ? state.liveShops.get(shop.slug) ?? null : null })
  }
  if ((m = p.match(/^\/api\/shops\/([^/]+)\/live\/viewer$/)) && method === 'POST') {
    const shop = findShop(decodeURIComponent(m[1])); if (!shop) return fail(404, 'NOT_FOUND', 'Shop not found')
    if (!state.enabled) return fail(503, 'LIVE_UNAVAILABLE', 'Live booths are not available yet.')
    const s = state.liveShops.get(shop.slug); if (!s) return fail(409, 'NOT_LIVE', 'This booth is not live right now.')
    return ok({ url: 'wss://livekit.fixture.invalid', token: 'fixture.token.notreal', room: 'room-' + shop.slug, session: s })
  }
  if ((m = p.match(/^\/api\/shops\/([^/]+)\/doorbell$/)) && method === 'POST') {
    if (!user) return unauth()
    const shop = findShop(decodeURIComponent(m[1])); if (!shop) return fail(404, 'NOT_FOUND', 'Shop not found')
    if (shop.ownerId && shop.ownerId === user.id) return fail(409, 'OWN_SHOP', 'This is your own booth.')
    const last = state.rings.filter((r) => r.email === user.email && r.slug === shop.slug).at(-1)
    if (last && now() - last.at < 600_000) return fail(429, 'RATE_LIMITED', 'You rang this doorbell a moment ago. The maker has been told.', { 'Retry-After': '600' })
    state.rings.push({ email: user.email, firstName: String(user.fullName || '').split(' ')[0] || 'Someone', slug: shop.slug, at: now() })
    return ok({ rung: true, notified: state.push })
  }
  if (p.startsWith('/api/seller/live')) {
    if (!user) return unauth()
    const shop = sellerShop(); if (!shop) return fail(403, 'FORBIDDEN', 'This area is for sellers.')
    if (p === '/api/seller/live' && method === 'GET') {
      const rings = state.rings.filter((r) => r.slug === shop.slug).slice().reverse().map((r) => ({ at: new Date(r.at).toISOString(), firstName: r.firstName }))
      return ok({ enabled: state.enabled, canGoLive: true, pushEnabled: state.push, devices: 0, session: state.enabled ? state.liveShops.get(shop.slug) ?? null : null, rings })
    }
    if (p === '/api/seller/live/start' && method === 'POST') {
      if (!state.enabled) return fail(503, 'LIVE_UNAVAILABLE', 'Live booths are not available yet.')
      const s = state.liveShops.get(shop.slug) || { id: 'live_fx_' + (++state.seq), title: '', startedAt: new Date(now()).toISOString() }
      state.liveShops.set(shop.slug, s)
      return ok({ session: s, url: 'wss://livekit.fixture.invalid', token: 'fixture.token.notreal', room: 'room-' + shop.slug })
    }
    if (p === '/api/seller/live/heartbeat' && method === 'POST') { const s = state.liveShops.get(shop.slug); return s ? ok({ session: s }) : fail(409, 'NOT_LIVE', 'Your booth is not live.') }
    if (p === '/api/seller/live/end' && method === 'POST') return ok({ ended: state.liveShops.delete(shop.slug) })
  }
  return null
}
