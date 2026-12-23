import { loadDatabaseConfig } from './database-config'
import { isObviousWeakSecret } from './credential-strength'
import { parseTrustedProxyHops } from './client-ip'
const list = (v?: string) => (v || '').split(',').map((s) => s.trim()).filter(Boolean)

// Only an explicit NODE_ENV of development or test counts as local. Anything else, including an unset
// NODE_ENV, is treated as a deployed environment (staging, preview, production) and must be configured safely.
const LOCAL_ENVS = ['development', 'test']
const DEV_JWT_SECRET = 'dev-only-change-me-dev-only-change-me'
const LOCAL_ORIGINS = 'http://localhost:3000,http://localhost:8081'
const SAME_SITE: Record<string, 'Lax' | 'Strict' | 'None'> = { lax: 'Lax', strict: 'Strict', none: 'None' }

/** Reads configuration and fails closed on unsafe values. Error messages name settings, never their values. */
export function loadEnv(e: Record<string, string | undefined> = process.env) {
  const nodeEnv = e.NODE_ENV?.trim() || 'unset'
  const local = LOCAL_ENVS.includes(nodeEnv)
  const problems: string[] = []
  const where = local ? '' : ` (NODE_ENV=${nodeEnv}; use NODE_ENV=development for local work)`

  // Access tokens are HS256: a guessable or published secret lets anyone sign a token for any user.
  let jwtSecret = e.JWT_SECRET?.trim() || ''
  if (!jwtSecret) {
    if (local) jwtSecret = DEV_JWT_SECRET
    else problems.push(`JWT_SECRET is required${where}`)
  } else if (!local && (jwtSecret.length < 32 || /^dev-only|change-?me/i.test(jwtSecret) || isObviousWeakSecret(jwtSecret))) {
    problems.push(`JWT_SECRET must be a random value of at least 32 characters, not a placeholder${where}`)
  }

  // Every allowed origin may call the API with the refresh cookie, so origins must be exact and, when deployed, HTTPS.
  const corsOrigins = list(e.CORS_ORIGINS ?? (local ? LOCAL_ORIGINS : ''))
  for (const origin of corsOrigins) {
    if (origin === '*' || origin === 'null') { problems.push(`CORS_ORIGINS cannot contain "${origin}" because the API allows credentials`); continue }
    let url: URL | null = null
    try { url = new URL(origin) } catch { /* reported below */ }
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== origin) problems.push('CORS_ORIGINS entries must be exact origins like https://shop.example.com (no path or trailing slash)')
    else if (!local && url.protocol !== 'https:') problems.push(`CORS_ORIGINS must use https outside local development${where}`)
  }

  // Extra https origins that listing photos and videos may link to, besides this API's own uploads (comma-separated).
  const mediaUrlAllowlist = list(e.MEDIA_URL_ALLOWLIST)
  for (const origin of mediaUrlAllowlist) {
    let url: URL | null = null
    try { url = new URL(origin) } catch { /* reported below */ }
    if (!url || url.protocol !== 'https:' || url.origin !== origin) problems.push('MEDIA_URL_ALLOWLIST entries must be exact https origins like https://images.example.com')
  }
  const trustedProxyHops = parseTrustedProxyHops(e.TRUSTED_PROXY_HOPS)
  if (trustedProxyHops === null) problems.push('TRUSTED_PROXY_HOPS must be a whole number, 0 or greater')

  const secureRaw = e.COOKIE_SECURE?.trim().toLowerCase()
  if (secureRaw && !['true', 'false'].includes(secureRaw)) problems.push('COOKIE_SECURE must be true or false')
  const cookieSecure = secureRaw ? secureRaw === 'true' : !local
  if (!local && !cookieSecure) problems.push(`COOKIE_SECURE must be true outside local development${where}`)
  const sameSiteRaw = e.COOKIE_SAMESITE?.trim()
  const cookieSameSite = sameSiteRaw ? SAME_SITE[sameSiteRaw.toLowerCase()] : local ? 'Lax' : 'None'
  if (!cookieSameSite) problems.push('COOKIE_SAMESITE must be Lax, Strict or None')
  else if (cookieSameSite === 'None' && !cookieSecure) problems.push('COOKIE_SAMESITE=None requires COOKIE_SECURE=true')

  const whole = (name: string, fallback: number, min: number, max: number) => {
    const raw = e[name]?.trim()
    if (!raw) return fallback
    if (!/^\d{1,6}$/.test(raw) || Number(raw) < min || Number(raw) > max) { problems.push(`${name} must be a whole number from ${min} to ${max}`); return fallback }
    return Number(raw)
  }
  // Reservation duration does not extend provider idempotency retention. Checkout/expiry independently enforce a
  // 23-hour unlinked-recovery cutoff; old ambiguous attempts require reconciliation after outages or long holds.
  const checkoutReservationMinutes = whole('CHECKOUT_RESERVATION_MINUTES', 60, 15, 1380)
  // Requests per 10 minutes for POST /api/orders; 0 disables a check. Behind a proxy, set the per-IP limit with care:
  // every buyer may appear to come from the proxy address.
  const checkoutRateLimitPerIp = whole('CHECKOUT_RATE_LIMIT_PER_IP', 30, 0, 100000)
  const checkoutRateLimitPerIdentity = whole('CHECKOUT_RATE_LIMIT_PER_IDENTITY', 10, 0, 100000)

  // CAPTCHA on sign-in and sign-up (Cloudflare Turnstile): both keys or neither, so the pages never ask for a check the API cannot verify.
  const turnstileSiteKey = e.TURNSTILE_SITE_KEY?.trim() || '', turnstileSecretKey = e.TURNSTILE_SECRET_KEY?.trim() || ''
  if (!!turnstileSiteKey !== !!turnstileSecretKey) problems.push('TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set together (or both left empty to turn CAPTCHA off)')

  // Media storage (Cloudflare R2 or any S3). All or nothing: a half-filled set would save photos nobody can open.
  const s3Vars = ['S3_BUCKET', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PUBLIC_BASE_URL'] as const
  const s3Set = s3Vars.filter((k) => e[k]?.trim())
  if (s3Set.length && s3Set.length < s3Vars.length) problems.push(`Media storage needs all of ${s3Vars.join(', ')} (or none, to save files on the API's own disk). Missing: ${s3Vars.filter((k) => !e[k]?.trim()).join(', ')}`)
  for (const [k, label] of [['S3_ENDPOINT', 'the bucket endpoint, like https://<account>.r2.cloudflarestorage.com'], ['S3_PUBLIC_BASE_URL', 'the public address of the bucket, like https://media.example.com or https://pub-….r2.dev']] as const) {
    const raw = e[k]?.trim()
    if (!raw) continue
    let url: URL | null = null
    try { url = new URL(raw) } catch { /* reported below */ }
    if (!url || url.protocol !== 'https:' || url.search || url.hash) problems.push(`${k} must be ${label} (https, no query)`)
  }

  if (problems.length) throw new Error('Unsafe API configuration:\n- ' + [...new Set(problems)].join('\n- '))

  const database = loadDatabaseConfig(e)
  const config = {
    port: Number(e.PORT || 4000),
    nodeEnv,
    databaseUrl: database.url,
    database,
    publicUrl: (e.PUBLIC_API_URL || `http://localhost:${e.PORT || 4000}`).replace(/\/$/, ''),
    webUrl: (e.WEB_URL || 'http://localhost:3000').replace(/\/$/, ''),
    corsOrigins,
    jwtSecret,
    accessTtlSec: 15 * 60,
    refreshTtlSec: 30 * 24 * 3600,
    cookieSecure,
    cookieSameSite: cookieSameSite!,
    mediaUrlAllowlist,
    trustedProxyHops: trustedProxyHops!,
    stripeSecretKey: e.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: e.STRIPE_WEBHOOK_SECRET || '',
    stripeConnectWebhookSecret: e.STRIPE_CONNECT_WEBHOOK_SECRET || '',
    stripeTestPublishableKey: e.STRIPE_TEST_PUBLISHABLE_KEY || '',
    stripeTestAccountId: e.STRIPE_TEST_ACCOUNT_ID || '',
    stripeTestCredentialDigest: e.STRIPE_TEST_CREDENTIAL_DIGEST || '',
    paymentSafetyEnabled: e.PAYMENT_SAFETY_ENABLED === 'true',
    connectOnboardingSafetyEnabled: e.CONNECT_ONBOARDING_SAFETY_ENABLED === 'true',
    allowUnpaidTestOrders: local && e.ALLOW_UNPAID_TEST_ORDERS === 'true',
    checkoutReservationMinutes,
    checkoutRateLimitPerIp,
    checkoutRateLimitPerIdentity,
    // Password-reset emails. Off until the mail worker (vb_mailer) and Resend are running: docs/PASSWORD_RESET_SETUP.md.
    passwordResetEnabled: e.PASSWORD_RESET_ENABLED === 'true',
    turnstile: { siteKey: turnstileSiteKey, secretKey: turnstileSecretKey },
    resendApiKey: e.RESEND_API_KEY || '',
    mailFrom: e.MAIL_FROM || 'VoxBooths <orders@voxbazaar.com>',
    s3: { bucket: e.S3_BUCKET || '', endpoint: e.S3_ENDPOINT || '', accessKeyId: e.S3_ACCESS_KEY_ID || '', secretAccessKey: e.S3_SECRET_ACCESS_KEY || '', publicBaseUrl: (e.S3_PUBLIC_BASE_URL || '').replace(/\/$/, '') },
  }
  if (!local && (!config.stripeSecretKey.trim() || !config.stripeWebhookSecret.trim())) console.warn('[warn] Stripe credentials are incomplete: checkout and payout onboarding are disabled.')
  return config
}

export const env = loadEnv()
