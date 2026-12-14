import { describe, expect, test } from 'bun:test'
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto'
import { b64url, encryptPayload, fromB64url, generateVapidKeys, readVapid, sendPush, subscriptionErrors, vapidAuthorization } from '../src/lib/web-push'

const hmac = (k: Uint8Array, d: Uint8Array) => createHmac('sha256', k).update(d).digest()

/** The browser side of RFC 8291: decrypts what encryptPayload produced. */
function decrypt(body: Buffer, uaPrivate: Buffer, uaPublic: Buffer, auth: Buffer) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20]!, asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen)
  const ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(uaPrivate)
  const shared = ecdh.computeSecret(asPublic)
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]))
  const prk = hmac(salt, ikm)
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16)
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12)
  const d = createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16))
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])
  return { rs, idlen, plain }
}

function browser() {
  const ua = createECDH('prime256v1'); ua.generateKeys()
  const auth = randomBytes(16)
  return { ua, auth, keys: { p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) } }
}

describe('web push encryption (RFC 8291)', () => {
  test('a browser can decrypt the message; the last-record delimiter is 0x02', () => {
    const b = browser()
    const body = encryptPayload(Buffer.from('{"title":"Live now"}'), b.keys.p256dh, b.keys.auth)
    const { rs, idlen, plain } = decrypt(body, b.ua.getPrivateKey(), b.ua.getPublicKey(), b.auth)
    expect([rs, idlen]).toEqual([4096, 65])
    expect(plain.at(-1)).toBe(2)
    expect(plain.subarray(0, -1).toString()).toBe('{"title":"Live now"}')
  })
  test('salt and sender key are fresh for every message', () => {
    const b = browser()
    const one = encryptPayload(Buffer.from('x'), b.keys.p256dh, b.keys.auth), two = encryptPayload(Buffer.from('x'), b.keys.p256dh, b.keys.auth)
    expect(one.subarray(0, 16).equals(two.subarray(0, 16))).toBe(false)
    expect(one.subarray(21, 86).equals(two.subarray(21, 86))).toBe(false)
  })
  test('the same inputs give the same bytes (deterministic for tests)', () => {
    const b = browser(), salt = randomBytes(16), senderPrivateKey = randomBytes(32)
    expect(encryptPayload(Buffer.from('x'), b.keys.p256dh, b.keys.auth, { salt, senderPrivateKey })
      .equals(encryptPayload(Buffer.from('x'), b.keys.p256dh, b.keys.auth, { salt, senderPrivateKey }))).toBe(true)
  })
  test('bad keys are refused', () => {
    const b = browser()
    expect(() => encryptPayload(Buffer.from('x'), 'AAAA', b.keys.auth)).toThrow()
    expect(() => encryptPayload(Buffer.from('x'), b.keys.p256dh, 'AAAA')).toThrow()
  })
})

describe('VAPID (RFC 8292)', () => {
  const pair = generateVapidKeys()
  const vapid = { ...pair, subject: 'mailto:support@voxbazaar.com' }
  test('settings are read only when complete and matching', () => {
    expect(readVapid({ VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: 'mailto:a@b.co' })).not.toBeNull()
    expect(readVapid({})).toBeNull()
    expect(readVapid({ VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: 'support' })).toBeNull()
    expect(readVapid({ VAPID_PUBLIC_KEY: generateVapidKeys().publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: 'mailto:a@b.co' })).toBeNull()
    expect(readVapid({ VAPID_PUBLIC_KEY: 'abc', VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: 'mailto:a@b.co' })).toBeNull()
  })
  test('the JWT is ES256, aimed at the push service origin, and verifies with the public key', () => {
    const h = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', vapid, 1_800_000_000)
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!
    expect(m[4]).toBe(pair.publicKey)
    expect(JSON.parse(fromB64url(m[1]!).toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(fromB64url(m[2]!).toString())).toEqual({ aud: 'https://fcm.googleapis.com', exp: 1_800_000_000 + 43_200, sub: 'mailto:support@voxbazaar.com' })
    const pub = fromB64url(pair.publicKey)
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33)) }, format: 'jwk' })
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, fromB64url(m[3]!))).toBe(true)
  })
  test('sendPush posts the encrypted body with the right headers and maps the answer', async () => {
    const b = browser(), seen: any[] = []
    const fake = (status: number) => (async (url: any, init: any) => { seen.push({ url, init }); return new Response(null, { status }) }) as any
    const sub = { endpoint: 'https://push.example.test/abc', ...b.keys }
    expect(await sendPush(sub, { title: 'Hi' }, vapid, { fetch: fake(201) })).toBe('sent')
    expect(seen[0].init.headers['Content-Encoding']).toBe('aes128gcm')
    expect(seen[0].init.headers.TTL).toBe('3600')
    expect(decrypt(Buffer.from(seen[0].init.body), b.ua.getPrivateKey(), b.ua.getPublicKey(), b.auth).plain.subarray(0, -1).toString()).toBe('{"title":"Hi"}')
    expect(await sendPush(sub, { title: 'Hi' }, vapid, { fetch: fake(410) })).toBe('gone')
    expect(await sendPush(sub, { title: 'Hi' }, vapid, { fetch: fake(404) })).toBe('gone')
    expect(await sendPush(sub, { title: 'Hi' }, vapid, { fetch: fake(500) })).toBe('failed')
    expect(await sendPush({ ...sub, endpoint: 'http://push.example.test/x' }, {}, vapid, { fetch: fake(201) })).toBe('failed')
    expect(await sendPush(sub, { big: 'x'.repeat(4000) }, vapid, { fetch: fake(201) })).toBe('failed')
    expect(await sendPush(sub, {}, vapid, { fetch: (async () => { throw new Error('offline') }) as any })).toBe('failed')
  })
  test('subscription shape checks', () => {
    const b = browser()
    expect(subscriptionErrors({ endpoint: 'https://push.example.test/a', keys: b.keys })).toEqual([])
    expect(subscriptionErrors({ endpoint: 'http://x', keys: {} }).map((e) => e.field)).toEqual(['endpoint', 'keys.p256dh', 'keys.auth'])
  })
})
