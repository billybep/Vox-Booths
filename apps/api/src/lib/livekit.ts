// LiveKit access tokens for live booths (Product Audit WP6), without the LiveKit SDK: a LiveKit token is an HS256 JWT
// signed with the project's API secret (https://docs.livekit.io/home/get-started/authentication/). The seller gets a
// token that may publish camera and microphone to their session's room; viewers get subscribe-only tokens. Video goes
// browser ↔ LiveKit directly; this API never relays media.
//
// Configuration (Railway): LIVEKIT_URL (wss://<project>.livekit.cloud), LIVEKIT_API_KEY, LIVEKIT_API_SECRET. Without
// all three, live booths are switched off: seller routes answer 503 LIVE_UNAVAILABLE and booths never show as live.
import { createHmac } from 'node:crypto'

export interface LiveKitConfig { url: string; apiKey: string; apiSecret: string }

/** LiveKit settings from the environment, or null (live booths off) when absent or malformed. */
export function readLiveKit(e: Record<string, string | undefined> = process.env): LiveKitConfig | null {
  const url = e.LIVEKIT_URL?.trim() || '', apiKey = e.LIVEKIT_API_KEY?.trim() || '', apiSecret = e.LIVEKIT_API_SECRET?.trim() || ''
  if (!url || !apiKey || !apiSecret) return null
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && ['localhost', '127.0.0.1'].includes(u.hostname))) return null
  if (apiSecret.length < 32) return null
  return { url: url.replace(/\/+$/, ''), apiKey, apiSecret }
}

const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')

export interface LiveGrant { room: string; identity: string; name?: string; publish: boolean; ttlSeconds?: number }

/** A signed LiveKit access token. Publishers may send camera and microphone only (no screen share, no data). */
export function liveKitToken(cfg: LiveKitConfig, g: LiveGrant, nowSec = Math.floor(Date.now() / 1000)): string {
  const ttl = g.ttlSeconds ?? (g.publish ? 4 * 3600 : 2 * 3600)
  const claims = {
    iss: cfg.apiKey, sub: g.identity, jti: g.identity, nbf: nowSec - 10, exp: nowSec + ttl,
    ...(g.name ? { name: g.name } : {}),
    video: g.publish
      ? { room: g.room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: ['camera', 'microphone'] }
      : { room: g.room, roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: false, hidden: true },
  }
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`
  return `${body}.${createHmac('sha256', cfg.apiSecret).update(body).digest('base64url')}`
}
