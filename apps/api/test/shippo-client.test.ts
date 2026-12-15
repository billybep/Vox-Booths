import { describe, expect, test } from 'bun:test'
import { amountToCents, createFakeShippo, createShippoClient, readShippo, ShippoConfigurationError, ShippoError } from '../src/lib/shippo'

// A fake test-mode token, assembled so secret scanners do not flag the fixture.
const TOKEN = ['shippo', 'test', 'fixture0'].join('_')
const addr = { name: 'Maker', street1: '1 Main St', city: 'Austin', state: 'TX', zip: '78701' }
const parcel = { lengthTenthsIn: 105, widthTenthsIn: 80, heightTenthsIn: 40, weightOz: 12 }

function recorder(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const seen: { url: string; init: RequestInit }[] = []
  return { seen, fetch: async (url: string, init: RequestInit) => { seen.push({ url, init }); return reply(url, init) } }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('readShippo', () => {
  test('missing token: off', () => { expect(readShippo({})).toBeNull(); expect(readShippo({ SHIPPO_API_TOKEN: '' })).toBeNull() })
  test('test token accepted anywhere', () => {
    expect(readShippo({ SHIPPO_API_TOKEN: TOKEN })).toEqual({ token: TOKEN, test: true })
    expect(readShippo({ SHIPPO_API_TOKEN: TOKEN, NODE_ENV: 'production' })?.test).toBe(true)
  })
  test('live token refused outside production and without approval', () => {
    expect(() => readShippo({ SHIPPO_API_TOKEN: 'shippo_live_x1' })).toThrow(ShippoConfigurationError)
    expect(() => readShippo({ SHIPPO_API_TOKEN: 'shippo_live_x1', NODE_ENV: 'production' })).toThrow(ShippoConfigurationError)
    expect(readShippo({ SHIPPO_API_TOKEN: 'shippo_live_x1', NODE_ENV: 'production', SHIPPO_LIVE_APPROVED: 'true' })?.test).toBe(false)
  })
  test('junk and padded tokens refused, and the message never echoes the token', () => {
    for (const t of ['sk_test_1', ' shippo_test_a', 'shippo_test_a b']) {
      try { readShippo({ SHIPPO_API_TOKEN: t }); throw new Error('accepted') } catch (e: any) { expect(e).toBeInstanceOf(ShippoConfigurationError); expect(e.message).not.toContain(t.trim()) }
    }
  })
})

describe('amountToCents (string parser, no floats)', () => {
  test('valid amounts', () => {
    expect(amountToCents('12.34')).toBe(1234); expect(amountToCents('5')).toBe(500); expect(amountToCents('5.5')).toBe(550)
    expect(amountToCents('0.10')).toBe(10); expect(amountToCents('19.990')).toBe(1999); expect(amountToCents('1234567.89')).toBe(123456789)
    expect(amountToCents('0.29')).toBe(29) // 0.29 * 100 = 28.999… as a float
  })
  test('refused', () => { for (const v of ['-1', '1e3', '1.234', '', 'abc', '1,000.00', 12.34, null]) expect(() => amountToCents(v as any)).toThrow(ShippoError) })
})

describe('createShippoClient', () => {
  test('rates: auth header, snake_case body, USD-only, cents, sorted', async () => {
    const r = recorder(() => json({ object_id: 'shp_1', rates: [
      { object_id: 'r_ups', amount: '12.10', currency: 'USD', provider: 'UPS', servicelevel: { token: 'ups_ground', name: 'Ground' }, estimated_days: 3 },
      { object_id: 'r_usps', amount: '5.45', currency: 'USD', provider: 'USPS', servicelevel: { token: 'usps_ground_advantage', name: 'Ground Advantage' }, estimated_days: 4 },
      { object_id: 'r_cad', amount: '3.00', currency: 'CAD', provider: 'X', servicelevel: { token: 'x', name: 'x' } },
      { object_id: 'r_bad', amount: '1e2', currency: 'USD', provider: 'X', servicelevel: { token: 'x', name: 'x' } },
    ] }))
    const rates = await createShippoClient({ token: TOKEN, test: true }, { fetch: r.fetch }).rates({ from: addr, to: addr, parcel })
    expect(rates.map((x) => [x.rateId, x.amountCents])).toEqual([['r_usps', 545], ['r_ups', 1210]])
    expect(rates[0]).toMatchObject({ shipmentId: 'shp_1', carrier: 'USPS', serviceToken: 'usps_ground_advantage', estimatedDays: 4 })
    const { url, init } = r.seen[0]!
    expect(url).toBe('https://api.goshippo.com/shipments/'); expect(init.method).toBe('POST')
    expect((init.headers as any).Authorization).toBe(`ShippoToken ${TOKEN}`)
    const body = JSON.parse(String(init.body))
    expect(body.parcels[0]).toEqual({ length: '10.5', width: '8.0', height: '4.0', distance_unit: 'in', weight: '12', mass_unit: 'oz' })
    expect(body.address_to).toEqual({ name: 'Maker', street1: '1 Main St', city: 'Austin', state: 'TX', zip: '78701', country: 'US' })
    expect(body.async).toBe(false)
  })
  test('buy label: PDF 4x6, metadata, mapped status', async () => {
    const r = recorder(() => json({ object_id: 'txn_1', status: 'SUCCESS', tracking_number: '9400', tracking_url_provider: 'https://t', label_url: 'https://l.pdf', rate: 'r_usps' }))
    const l = await createShippoClient({ token: TOKEN, test: true }, { fetch: r.fetch }).buyLabel({ rateId: 'r_usps', metadata: 'vo_1:r_usps' })
    expect(l).toEqual({ transactionId: 'txn_1', status: 'success', trackingNumber: '9400', trackingUrl: 'https://t', labelUrl: 'https://l.pdf', rateId: 'r_usps' })
    expect(JSON.parse(String(r.seen[0]!.init.body))).toEqual({ rate: 'r_usps', label_file_type: 'PDF_4x6', async: false, metadata: 'vo_1:r_usps' })
  })
  test('void and track', async () => {
    const r = recorder((url) => url.endsWith('/refunds/') ? json({ object_id: 'rf_1', status: 'QUEUED' }) : json({ tracking_status: { status: 'DELIVERED', status_date: '2026-12-01T00:00:00Z' }, eta: null }))
    const c = createShippoClient({ token: TOKEN, test: true }, { fetch: r.fetch })
    expect(await c.voidLabel('txn_1')).toEqual({ refundId: 'rf_1', status: 'queued' })
    expect(await c.track('usps', '9400111')).toMatchObject({ status: 'delivered', statusDate: '2026-12-01T00:00:00Z' })
    expect(r.seen[1]!.url).toBe('https://api.goshippo.com/tracks/usps/9400111')
  })
  test('path ids are validated before any call', async () => {
    const r = recorder(() => json({}))
    const c = createShippoClient({ token: TOKEN, test: true }, { fetch: r.fetch })
    await expect(c.label('../x')).rejects.toThrow(ShippoError)
    await expect(c.track('usps', '1/../2')).rejects.toThrow(ShippoError)
    expect(r.seen.length).toBe(0)
  })
  test('errors are redacted: no token, address or body in message or log', async () => {
    const r = recorder(() => json({ detail: '1 Main St Austin secret' }, 400))
    try { await createShippoClient({ token: TOKEN, test: true }, { fetch: r.fetch }).rates({ from: addr, to: addr, parcel }); throw new Error('no throw') } catch (e: any) {
      expect(e).toBeInstanceOf(ShippoError); expect(e.toLog()).toEqual({ event: 'shippo_error', httpStatus: 400, shippoCode: 'REJECTED' })
      const text = e.message + JSON.stringify(e.toLog())
      for (const s of [TOKEN, 'Main St', 'secret']) expect(text).not.toContain(s)
    }
  })
  test('timeout maps to TIMEOUT', async () => {
    const c = createShippoClient({ token: TOKEN, test: true }, { timeoutMs: 20, fetch: (_u, init) => new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason))) })
    await expect(c.label('txn_1')).rejects.toMatchObject({ code: 'TIMEOUT', status: 0 })
  })
  test('unexpected shapes are refused', async () => {
    const c = createShippoClient({ token: TOKEN, test: true }, { fetch: async () => json({ status: 'WEIRD' }) })
    await expect(c.label('txn_1')).rejects.toMatchObject({ code: 'BAD_TRANSACTION' })
  })
})

describe('fake client', () => {
  test('records calls, buys and voids', async () => {
    const f = createFakeShippo()
    const [rate] = await f.client.rates({ from: addr, to: addr, parcel })
    const l = await f.client.buyLabel({ rateId: rate!.rateId, metadata: 'k' })
    expect((await f.client.voidLabel(l.transactionId)).status).toBe('queued')
    expect(f.calls).toEqual(['rates', 'buyLabel', 'voidLabel'])
  })
  test('fail mode', async () => {
    const f = createFakeShippo({ fail: new ShippoError(0, 'TIMEOUT') })
    await expect(f.client.rates({ from: addr, to: addr, parcel })).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})
