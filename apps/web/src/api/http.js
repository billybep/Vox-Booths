// Remote implementation of the VoxBooths API contract (see docs/API_CONTRACT.md).
// The local adapter in ./local implements exactly the same functions.
import { http, refreshSession, requestBlob, tokenStore, beginAuthentication, acceptAuthentication, logoutSession } from './client'
import { prepareImageUpload } from '../lib/prepareImageUpload'

const authenticate = async (path, body) => { const ticket = beginAuthentication(); const data = await http.post(path, body, { auth: false }); acceptAuthentication(data, ticket); return data.user }

export const httpApi = {
  mode: 'remote',
  auth: {
    me: () => http.get('/api/auth/me'),
    restore: async () => {
      // Uses the shared refresh, so restoring a session never races another refresh of the same single-use token.
      try { return (await refreshSession()) ? await http.get('/api/auth/me') : null }
      catch { return null }
    },
    login: (body) => authenticate('/api/auth/login', body),
    register: (body) => authenticate('/api/auth/register', body),
    // Whether sign-in needs the security check (Turnstile) and its public site key. Older APIs without the route: off.
    captcha: () => http.get('/api/auth/captcha', { auth: false }),
    // Whether reset emails can be requested ({ available }). Older APIs without the GET route: treated as unavailable.
    passwordResetStatus: () => http.get('/api/auth/password-reset', { auth: false }),
    requestPasswordReset: (body) => http.post('/api/auth/password-reset', body, { auth: false }),
    logout: () => logoutSession(),
    confirmPasswordReset: (body) => http.post('/api/auth/password-reset/confirm', body, { auth: false }),
  },
  catalog: {
    categories: () => http.get('/api/categories'),
    products: (query) => http.list('/api/products', { query }).then((r) => ({ items: r.data, total: r.meta?.total ?? r.data.length, didYouMean: r.meta?.didYouMean ?? null })),
    // Type-ahead for the header search (routes/catalog.ts): a few products, shops and categories.
    suggest: (q) => http.get('/api/search/suggest', { query: { q } }),
    product: (slug) => http.get('/api/products/' + encodeURIComponent(slug)),
    shops: (query) => http.get('/api/shops', { query }),
    shop: (slug) => http.get('/api/shops/' + encodeURIComponent(slug)),
    home: () => http.get('/api/home'),
  },
  checkout: {
    quote: (body) => http.post('/api/checkout/quote', body),
  },
  orders: {
    create: (body, idempotencyKey, recoveryOnly = false) => http.post('/api/orders', body, {
      query: recoveryOnly ? { recover: '1' } : undefined,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      signal: AbortSignal.timeout(30_000),
    }),
    get: (id, key) => http.get('/api/orders/' + encodeURIComponent(id), { query: { key } }),
    resume: (id, key) => http.post(`/api/orders/${encodeURIComponent(id)}/payment`, { key }, { signal: AbortSignal.timeout(30_000) }),
    list: () => http.get('/api/orders'),
  },
  reviews: {
    create: (body) => http.post('/api/reviews', body),
    // WP8: buyers upload review photos here (not /api/media). Resized and stripped of metadata (GPS) first.
    uploadPhoto: async (file, { vendorOrderId, key }) => {
      const f = new FormData(); f.append('file', await prepareImageUpload(file, { maxEdge: 1600 })); f.append('vendorOrderId', vendorOrderId); if (key) f.append('key', key)
      return http.post('/api/reviews/photos', f)
    },
  },
  messages: {
    send: (body) => http.post('/api/messages', body),
    threads: () => http.get('/api/messages/threads'),
    reply: (threadId, body) => http.post(`/api/messages/threads/${threadId}`, { body }),
  },
  // Bazaar Days (apps/api/src/routes/bazaar-days.ts; tests/contract/bazaar-days.additive.json). Only
  // src/lib/bazaarDays.ts calls these. No field here is a money field.
  // Live store hours (apps/api/src/routes/catalog.ts). Public list of shops with hours today, open ones first.
  storeHours: {
    today: () => http.get('/api/store-hours/today'),
  },
  bazaarDays: {
    month: (month) => http.get('/api/bazaar-days', { query: { month } }),
    next: () => http.get('/api/bazaar-days/next'),
    detail: (idOrSlug) => http.get('/api/bazaar-days/' + encodeURIComponent(idOrSlug)),
    claim: (id) => http.post(`/api/bazaar-days/${encodeURIComponent(id)}/booths`, {}),
    withdraw: (id) => http.del(`/api/bazaar-days/${encodeURIComponent(id)}/booths/mine`),
    myBooths: () => http.get('/api/me/bazaar-booths'),
  },
  // Follow a maker and Bazaar Day reminders (apps/api/src/routes/follows.ts; tests/contract/follows.additive.json).
  follows: {
    state: (shopSlug) => http.get(`/api/shops/${encodeURIComponent(shopSlug)}/follow`),
    follow: (shopSlug) => http.put(`/api/shops/${encodeURIComponent(shopSlug)}/follow`, {}),
    unfollow: (shopSlug) => http.del(`/api/shops/${encodeURIComponent(shopSlug)}/follow`),
    mine: () => http.get('/api/me/following'),
  },
  // Live booths, doorbell and web push (apps/api/src/routes/live.ts; tests/contract/live.additive.json).
  push: {
    config: () => http.get('/api/push/config'),
    subscribe: (subscription) => http.put('/api/push/subscription', subscription),
    unsubscribe: (endpoint) => http.del('/api/push/subscription', { body: { endpoint } }),
    test: () => http.post('/api/push/test', {}),
  },
  live: {
    now: () => http.get('/api/live'),
    booth: (shopSlug) => http.get(`/api/shops/${encodeURIComponent(shopSlug)}/live`),
    watch: (shopSlug) => http.post(`/api/shops/${encodeURIComponent(shopSlug)}/live/viewer`, {}),
    ring: (shopSlug) => http.post(`/api/shops/${encodeURIComponent(shopSlug)}/doorbell`, {}),
    mine: () => http.get('/api/seller/live'),
    start: (title) => http.post('/api/seller/live/start', { title }),
    heartbeat: () => http.post('/api/seller/live/heartbeat', {}),
    end: () => http.post('/api/seller/live/end', {}),
  },
  reminders: {
    state: (idOrSlug) => http.get(`/api/bazaar-days/${encodeURIComponent(idOrSlug)}/reminder`),
    remind: (idOrSlug) => http.put(`/api/bazaar-days/${encodeURIComponent(idOrSlug)}/reminder`, {}),
    cancel: (idOrSlug) => http.del(`/api/bazaar-days/${encodeURIComponent(idOrSlug)}/reminder`),
    mine: () => http.get('/api/me/reminders'),
  },
  seller: {
    apply: (body) => http.post('/api/seller/applications', body),
    dashboard: () => http.get('/api/seller/dashboard'),
    shop: () => http.get('/api/seller/shop'),
    updateShop: (body) => http.put('/api/seller/shop', body),
    products: () => http.get('/api/seller/products'),
    product: (id) => http.get('/api/seller/products/' + id),
    saveProduct: (body) => (body.id ? http.put('/api/seller/products/' + body.id, body) : http.post('/api/seller/products', body)),
    deleteProduct: (id) => http.del('/api/seller/products/' + id),
    orders: () => http.get('/api/seller/orders'),
    updateOrder: (id, body) => http.patch('/api/seller/orders/' + id, body),
    shipping: () => http.get('/api/seller/shipping'),
    updateShipping: (body) => http.put('/api/seller/shipping', body),
    // Shipping with Shippo (apps/api/src/routes/shipping.ts; tests/contract/shipping.additive.json). kind: 'ship-from' | 'return'.
    // Seller plan: Starter (free) or Premium $19.99/month via Stripe Billing (apps/api/src/routes/subscriptions.ts).
    subscription: () => http.get('/api/seller/subscription'),
    chooseStarter: () => http.post('/api/seller/subscription/starter', {}),
    subscriptionCheckout: () => http.post('/api/seller/subscription/checkout', {}),
    subscriptionPortal: () => http.post('/api/seller/subscription/portal', {}),
    shippingSetup: () => http.get('/api/seller/shipping/setup'),
    saveShippingAddress: (kind, body) => http.put('/api/seller/shipping/addresses/' + kind, body),
    deleteShippingAddress: (kind) => http.del('/api/seller/shipping/addresses/' + kind),
    createParcelPreset: (body) => http.post('/api/seller/shipping/presets', body),
    updateParcelPreset: (id, body) => http.put('/api/seller/shipping/presets/' + encodeURIComponent(id), body),
    deleteParcelPreset: (id) => http.del('/api/seller/shipping/presets/' + encodeURIComponent(id)),
    setLiveRates: (body) => http.put('/api/seller/shipping/live-rates', body),
    // Shipping labels (apps/api/src/routes/labels.ts). The PDF comes through the API, never from a Shippo URL.
    labelRates: (vendorOrderId, body) => http.post(`/api/seller/orders/${encodeURIComponent(vendorOrderId)}/label-rates`, body),
    buyLabel: (vendorOrderId, body) => http.post(`/api/seller/orders/${encodeURIComponent(vendorOrderId)}/labels`, body),
    labelPdf: (shipmentId) => requestBlob(`/api/seller/shipments/${encodeURIComponent(shipmentId)}/label`),
    voidLabel: (shipmentId) => http.post(`/api/seller/shipments/${encodeURIComponent(shipmentId)}/void`, {}),
    storeHours: () => http.get('/api/seller/store-hours'),
    updateStoreHours: (body) => http.put('/api/seller/store-hours', body),
    payouts: () => http.get('/api/seller/payouts'),
    disputes: () => http.get('/api/seller/disputes'),
    startPayoutOnboarding: () => http.post('/api/seller/payouts/onboarding'),
    verification: () => http.get('/api/seller/verification'),
    submitVerification: (body) => http.put('/api/seller/verification', body),
    reviews: () => http.get('/api/seller/reviews'),
    replyReview: (id, body) => http.post(`/api/seller/reviews/${id}/reply`, { body }),
  },
  admin: {
    stats: () => http.get('/api/admin/stats'),
    sellers: (query) => http.get('/api/admin/sellers', { query }),
    reviewSeller: (id, body) => http.patch('/api/admin/sellers/' + id, body),
    products: (query) => http.get('/api/admin/products', { query }),
    moderateProduct: (id, body) => http.patch('/api/admin/products/' + id, body),
    orders: (query) => http.get('/api/admin/orders', { query }),
    refund: (orderId, body) => http.post(`/api/admin/orders/${orderId}/refunds`, body),
    reports: () => http.get('/api/admin/reports'),
    resolveReport: (id, body) => http.patch('/api/admin/reports/' + id, body),
    audit: () => http.get('/api/admin/audit'),
    reviews: () => http.get('/api/admin/reviews'),
    moderateReview: (id, body) => http.patch('/api/admin/reviews/' + id, body),
    users: (query) => http.get('/api/admin/users', { query }),
    updateUser: (id, body) => http.patch('/api/admin/users/' + id, body),
    addStaff: (body) => http.post('/api/admin/staff', body),
    mfaBegin: (body) => http.post('/api/admin/mfa/begin', body),
    mfaConfirm: (body) => http.post('/api/admin/mfa/confirm', body),
    categories: () => http.get('/api/admin/categories'),
    addCategory: (body) => http.post('/api/admin/categories', body),
    updateCategory: (slug, body) => http.patch('/api/admin/categories/' + slug, body),
    finance: (query) => http.get('/api/admin/finance', { query }),
    stripeStatus: () => http.get('/api/admin/stripe/status'),
    stripeConnectReviews: () => http.get('/api/admin/stripe/connect-reviews'),
    clearStripeConnectReview: (shopId, body) => http.post(`/api/admin/stripe/connect-reviews/${encodeURIComponent(shopId)}/clear`, body),
    shipments: (query) => http.get('/api/admin/shipments', { query }),
    disputes: (query) => http.get('/api/admin/disputes', { query }),
    resolveDispute: (id, body) => http.patch(`/api/admin/disputes/${encodeURIComponent(id)}`, body),
    settings: () => http.get('/api/admin/settings'),
    saveSettings: (body) => http.put('/api/admin/settings', body),
    // Marketplace Admin › Site images, plus image edits on listings and shops (see apps/api/src/routes/site-images.ts).
    siteImages: () => http.get('/api/admin/site-images'),
    saveSiteImage: (key, body) => http.put('/api/admin/site-images/' + encodeURIComponent(key), body),
    resetSiteImage: (key) => http.del('/api/admin/site-images/' + encodeURIComponent(key)),
    saveProductImages: (id, body) => http.put(`/api/admin/products/${encodeURIComponent(id)}/images`, body),
    saveShopImages: (id, body) => http.put(`/api/admin/shops/${encodeURIComponent(id)}/images`, body),
    // Bazaar Days (apps/api/src/routes/bazaar-days.ts). Only src/lib/bazaarDays.ts calls these.
    bazaarDays: (query) => http.get('/api/admin/bazaar-days', { query }),
    bazaarDay: (id) => http.get('/api/admin/bazaar-days/' + encodeURIComponent(id)),
    createBazaarDay: (body) => http.post('/api/admin/bazaar-days', body),
    updateBazaarDay: (id, body) => http.put('/api/admin/bazaar-days/' + encodeURIComponent(id), body),
    setBazaarDayStatus: (id, body) => http.patch('/api/admin/bazaar-days/' + encodeURIComponent(id), body),
    bazaarDayBooths: (id) => http.get(`/api/admin/bazaar-days/${encodeURIComponent(id)}/booths`),
  },
  reports: {
    create: (body) => http.post('/api/reports', body),
  },
  media: {
    // Photos are resized and stripped of metadata (GPS) in the browser first: see lib/prepareImageUpload.
    upload: async (file, options) => { const f = new FormData(); f.append('file', await prepareImageUpload(file, options)); return http.post('/api/media', f) },
  },
}
