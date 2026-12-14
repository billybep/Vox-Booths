// Web Push without a third-party library: message encryption (RFC 8291, aes128gcm content coding from RFC 8188) and
// VAPID sender identification (RFC 8292, ES256 JWT). Used for "live now" alerts to followers and doorbell alerts to
// sellers (lib/push-store.ts, routes/push.ts). Only node:crypto; nothing here touches the database.
//
// Configuration (Railway): VAPID_PUBLIC_KEY (base64url, 65-byte uncompressed P-256 point), VAPID_PRIVATE_KEY
// (base64url, 32-byte scalar) and VAPID_SUBJECT (mailto: or https: contact). Without all three, push is switched off
// and GET /api/push/config answers { enabled: false }. Generate a pair with: bun src/jobs/vapid-keys.ts
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto'

export interface VapidKeys { publicKey: string; privateKey: string; subject: string }
export interface PushSubscriptionKeys { endpoint: string; p256dh: string; auth: string }

export const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url')
export const fromB64url = (s: string) => Buffer.from(s, 'base64url')
const hmac = (key: Uint8Array, data: Uint8Array) => createHmac('sha256', key).update(data).digest()

/** VAPID settings from the environment, or null (push off) when absent or malformed. */
export function readVapid(e: Record<string, string | undefined> = process.env): VapidKeys | null {
  const publicKey = e.VAPID_PUBLIC_KEY?.trim() || '', privateKey = e.VAPID_PRIVATE_KEY?.trim() || '', subject = e.VAPID_SUBJECT?.trim() || ''
  if (!publicKey || !privateKey || !subject) return null
  if (!/^(mailto:|https:\/\/)/.test(subject)) return null
  const pub = fromB64url(publicKey), priv = fromB64url(privateKey)
  if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) return null
  try {
    // The public key must belong to the private key, or every push service refuses the JWT.
    const ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(priv)
    if (!ecdh.getPublicKey().equals(pub)) return null
  } catch { return null }
  return { publicKey, privateKey, subject }
}

/** A fresh VAPID key pair (base64url). */
export function generateVapidKeys() {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys()
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()) }
}

/** The Authorization header for one push service origin: `vapid t=<ES256 JWT>, k=<public key>`. */
export function vapidAuthorization(endpoint: string, vapid: VapidKeys, nowSec = Math.floor(Date.now() / 1000)): string {
  const pub = fromB64url(vapid.publicKey)
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey, x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)) }, format: 'jwk' })
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  // RFC 8292: aud is the push service origin; exp at most 24 hours ahead.
  const claims = b64url(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: vapid.subject })))
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${vapid.publicKey}`
}

/**
 * Encrypts one push message for a subscription (RFC 8291 §3, single aes128gcm record). `salt` and `senderPrivateKey`
 * are only for tests; normal calls use fresh random values.
 */
export function encryptPayload(payload: Uint8Array, p256dh: string, auth: string, testing?: { salt?: Uint8Array; senderPrivateKey?: Uint8Array }): Buffer {
  const uaPublic = fromB64url(p256dh), authSecret = fromB64url(auth)
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('invalid p256dh key')
  if (authSecret.length !== 16) throw new Error('invalid auth secret')
  const ecdh = createECDH('prime256v1')
  if (testing?.senderPrivateKey) ecdh.setPrivateKey(testing.senderPrivateKey); else ecdh.generateKeys()
  const asPublic = ecdh.getPublicKey(), shared = ecdh.computeSecret(uaPublic)
  const salt = testing?.salt ?? randomBytes(16)
  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public, 32)
  const prkKey = hmac(authSecret, shared)
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]))
  const prk = hmac(salt, ikm)
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16)
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12)
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  // One record: the plaintext followed by the 0x02 "last record" delimiter, no padding.
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096)
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body])
}

/** Push payloads stay small: browsers and push services cap them around 4 KB. */
export const MAX_PUSH_PAYLOAD = 3000

export type PushOutcome = 'sent' | 'gone' | 'failed'

/**
 * Sends one notification. 'gone' (404/410) means the browser dropped the subscription and it should be deleted;
 * 'failed' is anything else (the caller only logs it). Never throws.
 */
export async function sendPush(sub: PushSubscriptionKeys, message: Record<string, unknown>, vapid: VapidKeys,
  opts: { fetch?: typeof fetch; ttlSeconds?: number; urgency?: 'normal' | 'high' } = {}): Promise<PushOutcome> {
  try {
    const json = Buffer.from(JSON.stringify(message))
    if (json.length > MAX_PUSH_PAYLOAD) return 'failed'
    const url = new URL(sub.endpoint)
    if (url.protocol !== 'https:') return 'failed'
    const body = encryptPayload(json, sub.p256dh, sub.auth)
    const res = await (opts.fetch ?? fetch)(sub.endpoint, {
      method: 'POST', body: new Uint8Array(body),
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: String(opts.ttlSeconds ?? 3600),
        Urgency: opts.urgency ?? 'normal', Authorization: vapidAuthorization(sub.endpoint, vapid) },
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 404 || res.status === 410) return 'gone'
    return res.ok ? 'sent' : 'failed'
  } catch { return 'failed' }
}

/** Shape checks for a browser PushSubscription sent to POST /api/push/subscriptions (field errors, empty when valid). */
export function subscriptionErrors(body: any): { field: string; message: string }[] {
  const out: { field: string; message: string }[] = []
  let url: URL | null = null
  try { url = new URL(String(body?.endpoint ?? '')) } catch { /* reported below */ }
  if (!url || url.protocol !== 'https:' || String(body.endpoint).length > 1000) out.push({ field: 'endpoint', message: 'This browser sent an invalid push endpoint' })
  const p = typeof body?.keys?.p256dh === 'string' ? fromB64url(body.keys.p256dh) : null
  const a = typeof body?.keys?.auth === 'string' ? fromB64url(body.keys.auth) : null
  if (!p || p.length !== 65 || p[0] !== 4) out.push({ field: 'keys.p256dh', message: 'This browser sent an invalid push key' })
  if (!a || a.length !== 16) out.push({ field: 'keys.auth', message: 'This browser sent an invalid push key' })
  return out
}
