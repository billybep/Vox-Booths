// Rate limits for public routes that accept user input (MVP gap audit §9, item 4). Uses the same fixed-window limiter
// as checkout (lib/rate-limit.ts), one per route group. Each request counts against the client address (ctx.ip, which
// honours TRUSTED_PROXY_HOPS) and, when signed in, against the account. The account limit is lower, so one person is
// stopped before an address shared by several people (an office, a proxy) is.
//
// A blocked request gets 429 RATE_LIMITED in the standard error envelope with a Retry-After header. The log line holds
// the route and which limit was hit, never the address, the account, an email or the request content.
import { ApiError, type Ctx } from './http'
import { createRateLimiter, type RateLimiter } from './rate-limit'

export interface PublicLimit { route: string; windowMs: number; perIp: number; perUser: number }

const TEN_MINUTES = 10 * 60_000, HOUR = 60 * 60_000
export const PUBLIC_LIMITS = {
  messageStart: { route: 'POST /api/messages', windowMs: TEN_MINUTES, perIp: 20, perUser: 10 },
  messageReply: { route: 'POST /api/messages/threads/:id', windowMs: TEN_MINUTES, perIp: 60, perUser: 30 },
  report: { route: 'POST /api/reports', windowMs: HOUR, perIp: 20, perUser: 10 },
  media: { route: 'POST /api/media', windowMs: TEN_MINUTES, perIp: 120, perUser: 60 },
  reviewPhoto: { route: 'POST /api/reviews/photos', windowMs: TEN_MINUTES, perIp: 60, perUser: 30 },
  quote: { route: 'POST /api/checkout/quote', windowMs: TEN_MINUTES, perIp: 120, perUser: 60 },
} satisfies Record<string, PublicLimit>
export type PublicLimitName = keyof typeof PUBLIC_LIMITS

const limiters = new Map<PublicLimitName, RateLimiter>()
const limiterFor = (name: PublicLimitName) => {
  let l = limiters.get(name)
  if (!l) { l = createRateLimiter({ windowMs: PUBLIC_LIMITS[name].windowMs }); limiters.set(name, l) }
  return l
}

/** Counts this request for the route group; throws 429 RATE_LIMITED with Retry-After when a limit is exceeded. */
export function limitPublicRoute(ctx: Pick<Ctx, 'ip'>, name: PublicLimitName, userId: string | null) {
  const cfg = PUBLIC_LIMITS[name], limiter = limiterFor(name)
  const ipKey = 'ip:' + ctx.ip, userKey = userId ? 'user:' + userId : null
  const ipOk = limiter.hit(ipKey, cfg.perIp)
  const userOk = userKey === null || limiter.hit(userKey, cfg.perUser)
  if (ipOk && userOk) return
  const retryAfter = Math.max(ipOk ? 0 : limiter.retryAfterSeconds(ipKey), userOk || !userKey ? 0 : limiter.retryAfterSeconds(userKey), 1)
  console.warn(JSON.stringify({ event: 'rate_limited', route: cfg.route, reason: !userOk ? 'user_limit' : 'ip_limit' }))
  throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Please wait a few minutes and try again.', undefined, { 'Retry-After': String(retryAfter) })
}

/** Tests only: forget every count. */
export function resetPublicLimits() { for (const l of limiters.values()) l.clear() }
