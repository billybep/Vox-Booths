// The browser talks to the API through this app's own /api/* path, so the refresh-token
// cookie is first-party on every domain (staging *.vercel.app included).
const API_URL = (process.env.API_URL || 'http://localhost:4000').replace(/\/+$/, '')

// Public address of the media bucket (Cloudflare R2), set at build time on Netlify; empty while photos stay on the API's
// disk. src/lib/mediaImage.ts (imageSrcProps) decides which photos next/image may resize, by the same origin.
const MEDIA_BASE = process.env.NEXT_PUBLIC_MEDIA_BASE_URL || ''
const mediaPatterns = (() => {
  try { const u = new URL(MEDIA_BASE); return u.protocol === 'https:' ? [{ protocol: 'https', hostname: u.hostname, ...(u.port ? { port: u.port } : {}), pathname: '/**' }] : [] } catch { return [] }
})()

// Public storefront pages are the same for every visitor except for the language (vb_lang cookie): sign-in, the bag
// and saved items load in the browser after the page. So Netlify's CDN may keep the HTML for 60 s (the same freshness
// as the API data the server fetches, src/lib/server-api.js) and serve an older copy while it renders a new one in the
// background. Visitors then rarely wait for a sleeping server function (cold start), and fewer function runs count
// against the Netlify plan. One cached copy per language (Netlify-Vary). Prices, stock and totals are still checked by
// the API at checkout. Account, bag, checkout, orders, sign-in, My Shop Dashboard and Marketplace Admin are never cached.
// Other hosts ignore these Netlify-only headers.
const CDN_CACHED_PAGES = ['/', '/products', '/product/:slug', '/shop/:slug', '/makers', '/local', '/bazaar-days', '/bazaar-days/:slug', '/help/:topic', '/sell']
const CDN_CACHE = [
  { key: 'Netlify-CDN-Cache-Control', value: 'public, durable, s-maxage=60, stale-while-revalidate=86400' },
  { key: 'Netlify-Vary', value: 'cookie=vb_lang' },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@voxbazaar/shared'],
  poweredByHeader: false,
  // AVIF first (about 20-30% smaller than WebP for the same look), WebP for browsers without AVIF.
  images: { formats: ['image/avif', 'image/webp'], remotePatterns: mediaPatterns },
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${API_URL}/api/:path*` },
      { source: '/uploads/:path*', destination: `${API_URL}/uploads/:path*` },
    ]
  },
  async headers() {
    return [...CDN_CACHED_PAGES.map((source) => ({ source, headers: CDN_CACHE })), { source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ] }]
  },
}
export default nextConfig
