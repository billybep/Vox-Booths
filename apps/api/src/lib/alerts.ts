// Operator alerts: one short message to a chat webhook (Slack incoming webhook or Discord webhook) when something needs a
// person: an unhandled API error or a failed scheduled job. Off unless ALERT_WEBHOOK_URL is set (https only; the URL is
// a secret and lives only in Railway). Messages carry only allow-listed fields from error-log.ts, never a request body,
// error message or database detail. Rate limited: the same alert at most once per 10 minutes, 30 alerts per hour.

export interface AlertConfig { url: string; service: string }
export type AlertFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>

const SAME_KEY_MS = 10 * 60_000, HOUR_MS = 60 * 60_000, PER_HOUR = 30

export function readAlertConfig(e: Record<string, string | undefined> = process.env): AlertConfig | null {
  const raw = (e.ALERT_WEBHOOK_URL || '').trim()
  if (!raw) return null
  let url: URL
  try { url = new URL(raw) } catch { console.warn('[warn] ALERT_WEBHOOK_URL is not a URL: alerts are off.'); return null }
  if (url.protocol !== 'https:') { console.warn('[warn] ALERT_WEBHOOK_URL must use https: alerts are off.'); return null }
  return { url: url.toString(), service: (e.ALERT_SERVICE_NAME || 'VoxBooths API').slice(0, 60) }
}

export function createAlerter(config: AlertConfig | null, deps: { fetch?: AlertFetch; now?: () => number } = {}) {
  const send = deps.fetch ?? (globalThis.fetch as unknown as AlertFetch)
  const now = deps.now ?? Date.now
  const lastByKey = new Map<string, number>()
  let windowStart = 0, sentInWindow = 0
  return {
    enabled: !!config,
    /** Returns true when a message was handed to the webhook. Never throws. */
    async alert(key: string, text: string): Promise<boolean> {
      if (!config) return false
      const t = now()
      const last = lastByKey.get(key)
      if (last !== undefined && t - last < SAME_KEY_MS) return false
      if (t - windowStart >= HOUR_MS) { windowStart = t; sentInWindow = 0 }
      if (sentInWindow >= PER_HOUR) return false
      lastByKey.set(key, t); sentInWindow++
      if (lastByKey.size > 500) lastByKey.delete(lastByKey.keys().next().value!)
      const message = `[${config.service}] ${text}`.slice(0, 1500)
      try {
        const res = await send(config.url, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: message, content: message }), signal: AbortSignal.timeout(5000) })
        return res.ok
      } catch { return false }
    },
  }
}

let shared: ReturnType<typeof createAlerter> | null = null
export const alerter = () => (shared ??= createAlerter(readAlertConfig()))

/** One line for an unhandled error record from error-log.ts (allow-listed fields only). */
export function errorAlertText(r: Record<string, unknown>) {
  const where = `${String(r.method || '')} ${String(r.path || '')}`.trim()
  const what = r.event === 'unhandled_database_error' ? `database error ${r.sqlState}${r.code ? ` ${r.code}` : ''}${r.constraint ? ` (${r.constraint})` : ''}` : `error ${r.name}`
  return `Unhandled ${what} on ${where}`
}
