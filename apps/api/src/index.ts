import {assertAuthSchema} from './lib/auth'
import { Router, ApiError, fail, json, corsHeaders, parseCookies, type Ctx } from './lib/http'
import { env } from './lib/env'
import { authRoutes } from './routes/auth'
import { catalogRoutes } from './routes/catalog'
import { orderRoutes } from './routes/orders'
import { sellerRoutes } from './routes/seller'
import { adminRoutes } from './routes/admin'
import { miscRoutes } from './routes/misc'
import { bazaarDayRoutes } from './routes/bazaar-days'
import { siteImageRoutes } from './routes/site-images'
import { followRoutes } from './routes/follows'
import { liveRoutes } from './routes/live'
import { shippingRoutes } from './routes/shipping'
import { labelRoutes } from './routes/labels'
import { shippoWebhookRoutes } from './routes/shippo-webhook'
import { adminShipmentRoutes } from './routes/admin-shipments'
import { adminStripeRoutes } from './routes/admin-stripe'
import { subscriptionRoutes } from './routes/subscriptions'
import { disputeRoutes } from './routes/disputes'
import { logUnhandledError } from './lib/error-log'
import { clientIp } from './lib/client-ip'
import { sharedDatabaseError } from './lib/database-errors'
import { listenPlan, startApi } from './lib/listen'

export const router = new Router()
for (const register of [authRoutes, catalogRoutes, orderRoutes, sellerRoutes, adminRoutes, siteImageRoutes, bazaarDayRoutes, followRoutes, liveRoutes, shippingRoutes, labelRoutes, shippoWebhookRoutes, adminShipmentRoutes, subscriptionRoutes, adminStripeRoutes, (r: any) => disputeRoutes(r), miscRoutes]) register(router)

// Sent on every API response: JSON is never sniffed as HTML, never framed, and never leaks the URL as a referrer.
export const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }

export async function handle(req: Request, server?: { requestIP(r: Request): { address: string } | null }): Promise<Response> {
  const url = new URL(req.url)
  // Staff MFA enrollment carries credentials: no response on these paths may be cached, errors included.
  const cors = { ...corsHeaders(req.headers.get('origin')), ...SECURITY_HEADERS, ...(url.pathname.startsWith('/api/admin/mfa/') || url.pathname.startsWith('/api/auth/') ? { 'Cache-Control': 'no-store' } : {}) }
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  try {
    const hit = router.match(req.method, url.pathname)
    if (!hit) return json(404, { error: { code: 'NOT_FOUND', message: 'Route not found' } }, cors)
    if (hit === 'method') return json(405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' } }, cors)
    const ctx: Ctx = { req, url, params: hit.params, query: url.searchParams, body: undefined, ip: clientIp(req, server?.requestIP(req)?.address, env.trustedProxyHops), cookies: parseCookies(req.headers.get('cookie')), setCookie: [] }
    if (!['GET', 'HEAD'].includes(req.method)) {
      // Compare the media type, not a substring in attacker-controlled parameters.
      const type = (req.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
      if (['/api/auth/logout', '/api/auth/refresh'].includes(url.pathname) && type && type !== 'application/json')
        fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Session requests must use application/json or an empty body.')
      if (url.pathname === '/api/webhooks/stripe') ctx.body = await req.text()
      else if (type === 'multipart/form-data') ctx.body = await req.formData()
      else if (type === 'application/json') { const t = await req.text(); ctx.body = t ? JSON.parse(t) : {} }
      else ctx.body = {}
    }
    const result: any = await hit.handler(ctx)
    if (result instanceof Response) return result
    const headers = new Headers(cors)
    for (const c of ctx.setCookie) headers.append('Set-Cookie', c)
    headers.set('Content-Type', 'application/json; charset=utf-8')
    if (ctx.noStore) headers.set('Cache-Control', 'no-store')
    else if (ctx.cacheControl) headers.set('Cache-Control', ctx.cacheControl)
    const payload = result?.__envelope ? { data: result.data, meta: result.meta } : { data: result }
    return new Response(JSON.stringify(payload), { status: req.method === 'POST' && !url.pathname.startsWith('/api/auth') && !url.pathname.startsWith('/api/checkout') ? 201 : 200, headers })
  } catch (e: any) {
    if (e instanceof URIError) return json(400, { error: { code: 'BAD_ENCODING', message: 'Invalid request encoding' } }, cors)
    if (e instanceof SyntaxError) return json(400, { error: { code: 'BAD_JSON', message: 'Invalid JSON body' } }, cors)
    if (e instanceof ApiError) return json(e.status, { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } }, { ...cors, ...(e.headers || {}) })
    logUnhandledError(req.method, url.pathname, e)
    const shared = sharedDatabaseError(e)
    if (shared) return json(shared.status, { error: { code: shared.code, message: shared.message } }, cors)
    return json(500, { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } }, cors)
  }
}

if (import.meta.main) {
  // Loopback only in local development; API_HOST is required elsewhere (src/lib/listen.ts). Checked before the database.
  const plan = listenPlan(process.env)
  await assertAuthSchema()
  const servers = startApi(plan, { port: env.port, maxRequestBodySize: 110 * 1024 * 1024, fetch: (req: Request, srv: any) => handle(req, srv) })
  for (const server of servers) console.log(`VoxBooths API listening on ${server.url}`)
  // Bazaar Day reminders (migration 0018): once a minute, safe with several API instances. REMINDERS=off turns it off.
  if (process.env.REMINDERS !== 'off') {
    const [{ sql }, { sendMail }, { startReminderLoop }] = await Promise.all([import('./lib/db'), import('./lib/services'), import('./lib/reminder-sender')])
    startReminderLoop(sql as any, { webUrl: env.webUrl, send: sendMail })
  }
  // Shippo tracking (migration 0022): stored webhook events and reconciliation, only when Shippo is configured.
  if (process.env.TRACKING !== 'off') {
    const shippo = await import('./lib/shippo'), config = shippo.readShippo()
    if (config) {
      const [{ sql }, { startTrackingLoop }] = await Promise.all([import('./lib/db'), import('./lib/tracking-worker')])
      startTrackingLoop(sql as any, shippo.createShippoClient(config))
    }
  }
}
