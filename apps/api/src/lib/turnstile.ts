// Cloudflare Turnstile (CAPTCHA) for sign-in and sign-up. Off unless both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are
// set, so a new owner turns it on with their own Cloudflare account and no code change.
//
// Outcomes: 'ok' (a person passed), 'failed' (missing, expired, reused or forged token) and 'unavailable' (Cloudflare
// could not be reached in time). Sign-in stays open when Cloudflare is down: the per-IP limiter and the per-account
// lockout still apply, and an attacker cannot cause a Cloudflare outage. Logs hold the outcome and error codes only,
// never the token or the secret.

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
/** Cloudflare's tokens are at most 2048 characters. */
const TOKEN = /^[A-Za-z0-9_\-.:]{10,2048}$/

export type CaptchaOutcome = 'ok' | 'failed' | 'unavailable'
export interface CaptchaConfig { siteKey: string; secretKey: string }
export interface CaptchaVerifier {
  enabled: boolean
  /** The public site key the sign-in pages render, or null when CAPTCHA is off. */
  siteKey: string | null
  verify(token: unknown, ip?: string): Promise<CaptchaOutcome>
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Log = (line: Record<string, unknown>) => void

export function createCaptchaVerifier(config: CaptchaConfig | undefined, opts: { fetch?: Fetch; timeoutMs?: number; log?: Log } = {}): CaptchaVerifier {
  // Test doubles of the env module may leave the setting out: that means off.
  const siteKey = config?.siteKey || '', secretKey = config?.secretKey || ''
  const enabled = !!(siteKey && secretKey)
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetch(url, init))
  const timeoutMs = opts.timeoutMs ?? 5000
  const log: Log = opts.log ?? ((line) => console.warn(JSON.stringify(line)))
  return {
    enabled,
    siteKey: enabled ? siteKey : null,
    async verify(token, ip) {
      if (!enabled) return 'ok'
      if (typeof token !== 'string' || !TOKEN.test(token)) return 'failed'
      const body = new URLSearchParams({ secret: secretKey, response: token })
      if (ip && ip !== 'unknown') body.set('remoteip', ip)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await doFetch(SITEVERIFY_URL, { method: 'POST', body, signal: controller.signal })
        if (!res.ok) { log({ event: 'captcha_unavailable', status: res.status }); return 'unavailable' }
        const data = await res.json().catch(() => null) as { success?: unknown; 'error-codes'?: unknown } | null
        if (data?.success === true) return 'ok'
        const codes = Array.isArray(data?.['error-codes']) ? (data!['error-codes'] as unknown[]).filter((c) => typeof c === 'string').slice(0, 5) : []
        // A wrong secret is our configuration, not the visitor: keep sign-in open and say so loudly.
        if (codes.includes('invalid-input-secret') || codes.includes('missing-input-secret')) { log({ event: 'captcha_misconfigured', codes }); return 'unavailable' }
        if (codes.includes('internal-error')) { log({ event: 'captcha_unavailable', codes }); return 'unavailable' }
        return 'failed'
      } catch {
        log({ event: 'captcha_unavailable', reason: controller.signal.aborted ? 'timeout' : 'network' })
        return 'unavailable'
      } finally { clearTimeout(timer) }
    },
  }
}
