// Server-only Shippo client (docs/SHIPPO_INTEGRATION_PLAN.md, PR 2). Used by routes/shipping.ts, routes/labels.ts,
// lib/live-rates.ts and lib/shippo-tracking.ts.
//
// Wire format checked against Shippo's official SDK (npm `shippo` 2.19.1, models/components):
//   base https://api.goshippo.com, header `Authorization: ShippoToken <token>`, snake_case JSON;
//   POST /addresses (validate: true), POST /shipments (rates), POST /transactions (label),
//   GET /transactions/:id, POST /refunds (void), GET /tracks/:carrier/:number.
//   Rate.amount is a decimal string; Transaction.status WAITING|QUEUED|SUCCESS|ERROR|REFUNDED|REFUNDPENDING|REFUNDREJECTED;
//   tracking_status.status UNKNOWN|PRE_TRANSIT|TRANSIT|DELIVERED|RETURNED|FAILURE; Refund.status QUEUED|PENDING|SUCCESS|ERROR.
//
// Rules: the token never leaves this module and is never logged; errors carry only an HTTP status and a code,
// never request or response bodies (they contain addresses); amounts become integer cents through a string
// parser, never floats; anything that is not USD is refused.

export const SHIPPO_BASE_URL = 'https://api.goshippo.com'
export const SHIPPO_TIMEOUT_MS = 8000

export interface ShippoConfig { token: string; test: boolean }

export class ShippoConfigurationError extends Error {
  constructor(message: string) { super(message); this.name = 'ShippoConfigurationError' }
}

/**
 * Reads SHIPPO_API_TOKEN. Missing → null (live rates and labels stay off, the flat rate applies).
 * Outside production only a `shippo_test_` token is accepted; in production a live token also needs
 * SHIPPO_LIVE_APPROVED=true. A token that breaks these rules stops startup instead of being used.
 */
export function readShippo(env: Record<string, string | undefined> = process.env): ShippoConfig | null {
  const token = env.SHIPPO_API_TOKEN
  if (token == null || token === '') return null
  if (token !== token.trim() || !/^shippo_(test|live)_[A-Za-z0-9]+$/.test(token)) throw new ShippoConfigurationError('SHIPPO_API_TOKEN is not a Shippo API token.')
  const test = token.startsWith('shippo_test_')
  if (!test) {
    if (env.NODE_ENV !== 'production') throw new ShippoConfigurationError('Only a Shippo test token (shippo_test_…) is accepted outside production.')
    if (env.SHIPPO_LIVE_APPROVED !== 'true') throw new ShippoConfigurationError('A live Shippo token needs SHIPPO_LIVE_APPROVED=true.')
  }
  return { token, test }
}

/**
 * Reads SHIPPO_WEBHOOK_TOKEN, the secret part of the webhook URL registered with Shippo
 * (POST /api/webhooks/shippo?token=…). Missing → null (the webhook answers 404 and tracking relies on reconciliation).
 */
export function readShippoWebhookToken(env: Record<string, string | undefined> = process.env): string | null {
  const t = env.SHIPPO_WEBHOOK_TOKEN
  if (t == null || t === '') return null
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(t)) throw new ShippoConfigurationError('SHIPPO_WEBHOOK_TOKEN must be 32 to 128 letters, digits, _ or -.')
  return t
}

/** "12.34" → 1234. Refuses negatives, more than 2 decimals after trimming zeros, exponents and junk. */
export function amountToCents(amount: unknown): number {
  if (typeof amount !== 'string') throw new ShippoError(502, 'BAD_AMOUNT')
  const m = /^(\d{1,7})(?:\.(\d+))?$/.exec(amount.trim())
  if (!m) throw new ShippoError(502, 'BAD_AMOUNT')
  const frac = (m[2] ?? '').replace(/0+$/, '')
  if (frac.length > 2) throw new ShippoError(502, 'BAD_AMOUNT')
  return Number(m[1]) * 100 + Number(frac.padEnd(2, '0') || '0')
}

/** Redacted error: status and a short code only. */
export class ShippoError extends Error {
  constructor(readonly status: number, readonly code: string) { super(`Shippo request failed (${status} ${code})`); this.name = 'ShippoError' }
  /** Safe to log. */
  toLog() { return { event: 'shippo_error', httpStatus: this.status, shippoCode: this.code } }
}

export interface ShippoAddress { name: string; street1: string; street2?: string; city: string; state: string; zip: string; country?: 'US'; phone?: string; email?: string }
/** Integers only: tenths of an inch and ounces (plan §2). */
export interface Parcel { lengthTenthsIn: number; widthTenthsIn: number; heightTenthsIn: number; weightOz: number }
export interface ShippoRate { rateId: string; shipmentId: string; carrier: string; serviceToken: string; serviceName: string; amountCents: number; estimatedDays: number | null }
export type LabelStatus = 'pending' | 'success' | 'error' | 'refunded' | 'refund_pending' | 'refund_rejected'
export interface ShippoLabel { transactionId: string; status: LabelStatus; trackingNumber: string | null; trackingUrl: string | null; labelUrl: string | null; rateId: string | null }
export type TrackingStatus = 'unknown' | 'pre_transit' | 'transit' | 'delivered' | 'returned' | 'failure'
export interface ShippoTracking { carrier: string; trackingNumber: string; status: TrackingStatus; statusDate: string | null; eta: string | null }
export type RefundStatus = 'queued' | 'pending' | 'success' | 'error'

export interface ShippoClient {
  validateAddress(a: ShippoAddress): Promise<{ valid: boolean; residential: boolean | null; addressId: string | null }>
  /** returnTo: printed as the label's return address when it differs from the ship-from address (§6a). */
  rates(input: { from: ShippoAddress; to: ShippoAddress; parcel: Parcel; metadata?: string; returnTo?: ShippoAddress }): Promise<ShippoRate[]>
  buyLabel(input: { rateId: string; metadata: string }): Promise<ShippoLabel>
  label(transactionId: string): Promise<ShippoLabel>
  voidLabel(transactionId: string): Promise<{ refundId: string; status: RefundStatus }>
  track(carrier: string, trackingNumber: string): Promise<ShippoTracking>
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

const ID = /^[A-Za-z0-9_-]{1,64}$/
const id = (v: string, what: string) => { if (!ID.test(v)) throw new ShippoError(400, `BAD_${what}`); return v }
const decimal = (tenths: number) => { if (!Number.isInteger(tenths) || tenths <= 0) throw new ShippoError(400, 'BAD_PARCEL'); return `${Math.floor(tenths / 10)}.${tenths % 10}` }
const ounces = (oz: number) => { if (!Number.isInteger(oz) || oz <= 0) throw new ShippoError(400, 'BAD_PARCEL'); return String(oz) }

function addressBody(a: ShippoAddress) {
  return { name: a.name, street1: a.street1, ...(a.street2 ? { street2: a.street2 } : {}), city: a.city, state: a.state, zip: a.zip, country: 'US', ...(a.phone ? { phone: a.phone } : {}), ...(a.email ? { email: a.email } : {}) }
}

const LABEL_STATUS: Record<string, LabelStatus> = { WAITING: 'pending', QUEUED: 'pending', SUCCESS: 'success', ERROR: 'error', REFUNDED: 'refunded', REFUNDPENDING: 'refund_pending', REFUNDREJECTED: 'refund_rejected' }
const TRACK_STATUS: Record<string, TrackingStatus> = { UNKNOWN: 'unknown', PRE_TRANSIT: 'pre_transit', TRANSIT: 'transit', DELIVERED: 'delivered', RETURNED: 'returned', FAILURE: 'failure' }
const REFUND_STATUS: Record<string, RefundStatus> = { QUEUED: 'queued', PENDING: 'pending', SUCCESS: 'success', ERROR: 'error' }

function toLabel(t: any): ShippoLabel {
  const status = LABEL_STATUS[String(t?.status)]
  if (!status || typeof t?.object_id !== 'string') throw new ShippoError(502, 'BAD_TRANSACTION')
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return { transactionId: t.object_id, status, trackingNumber: str(t.tracking_number), trackingUrl: str(t.tracking_url_provider), labelUrl: str(t.label_url), rateId: typeof t.rate === 'string' ? t.rate : str(t.rate?.object_id) }
}

export function createShippoClient(config: ShippoConfig, opts: { fetch?: Fetch; baseUrl?: string; timeoutMs?: number } = {}): ShippoClient {
  const doFetch: Fetch = opts.fetch ?? ((u, i) => fetch(u, i))
  const base = opts.baseUrl ?? SHIPPO_BASE_URL
  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    let res: Response
    try {
      res = await doFetch(base + path, {
        method, signal: AbortSignal.timeout(opts.timeoutMs ?? SHIPPO_TIMEOUT_MS),
        headers: { Authorization: `ShippoToken ${config.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch (e: any) {
      throw new ShippoError(0, e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK')
    }
    if (!res.ok) throw new ShippoError(res.status, res.status === 401 || res.status === 403 ? 'UNAUTHORIZED' : res.status === 404 ? 'NOT_FOUND' : res.status === 429 ? 'RATE_LIMITED' : res.status >= 500 ? 'UPSTREAM' : 'REJECTED')
    try { return await res.json() } catch { throw new ShippoError(502, 'BAD_JSON') }
  }

  return {
    async validateAddress(a) {
      const r = await call('POST', '/addresses/', { ...addressBody(a), validate: true })
      return { valid: r?.validation_results?.is_valid === true, residential: typeof r?.is_residential === 'boolean' ? r.is_residential : null, addressId: typeof r?.object_id === 'string' ? r.object_id : null }
    },
    async rates({ from, to, parcel, metadata, returnTo }) {
      const body = {
        address_from: addressBody(from), address_to: addressBody(to), ...(returnTo ? { address_return: addressBody(returnTo) } : {}), async: false,
        parcels: [{ length: decimal(parcel.lengthTenthsIn), width: decimal(parcel.widthTenthsIn), height: decimal(parcel.heightTenthsIn), distance_unit: 'in', weight: ounces(parcel.weightOz), mass_unit: 'oz' }],
        ...(metadata ? { metadata: metadata.slice(0, 100) } : {}),
      }
      const s = await call('POST', '/shipments/', body)
      if (typeof s?.object_id !== 'string' || !Array.isArray(s?.rates)) throw new ShippoError(502, 'BAD_SHIPMENT')
      const out: ShippoRate[] = []
      for (const r of s.rates) {
        if (r?.currency !== 'USD' || typeof r?.object_id !== 'string') continue // only USD rates are ever offered
        let amountCents: number
        try { amountCents = amountToCents(r.amount) } catch { continue }
        out.push({
          rateId: r.object_id, shipmentId: s.object_id, carrier: String(r.provider ?? ''), serviceToken: String(r.servicelevel?.token ?? ''),
          serviceName: String(r.servicelevel?.name ?? ''), amountCents, estimatedDays: Number.isInteger(r.estimated_days) ? r.estimated_days : null,
        })
      }
      return out.sort((a, b) => a.amountCents - b.amountCents)
    },
    async buyLabel({ rateId, metadata }) {
      return toLabel(await call('POST', '/transactions/', { rate: id(rateId, 'RATE'), label_file_type: 'PDF_4x6', async: false, metadata: metadata.slice(0, 100) }))
    },
    async label(transactionId) { return toLabel(await call('GET', `/transactions/${id(transactionId, 'TRANSACTION')}`)) },
    async voidLabel(transactionId) {
      const r = await call('POST', '/refunds/', { transaction: id(transactionId, 'TRANSACTION'), async: false })
      const status = REFUND_STATUS[String(r?.status)]
      if (!status || typeof r?.object_id !== 'string') throw new ShippoError(502, 'BAD_REFUND')
      return { refundId: r.object_id, status }
    },
    async track(carrier, trackingNumber) {
      if (!/^[a-z_]{2,32}$/.test(carrier)) throw new ShippoError(400, 'BAD_CARRIER')
      if (!/^[A-Za-z0-9-]{4,64}$/.test(trackingNumber)) throw new ShippoError(400, 'BAD_TRACKING_NUMBER')
      const t = await call('GET', `/tracks/${carrier}/${trackingNumber}`)
      const ts = t?.tracking_status
      return { carrier, trackingNumber, status: TRACK_STATUS[String(ts?.status)] ?? 'unknown', statusDate: typeof ts?.status_date === 'string' ? ts.status_date : null, eta: typeof t?.eta === 'string' ? t.eta : null }
    },
  }
}

/** In-memory fake for tests (Shippo is never called from CI). */
export function createFakeShippo(seed: { rates?: Omit<ShippoRate, 'shipmentId'>[]; fail?: ShippoError } = {}) {
  const labels = new Map<string, ShippoLabel>(), calls: string[] = []
  let n = 0
  const guard = (name: string) => { calls.push(name); if (seed.fail) throw seed.fail }
  const client: ShippoClient = {
    async validateAddress() { guard('validateAddress'); return { valid: true, residential: false, addressId: 'adr_fake' } },
    async rates() { guard('rates'); const shipmentId = `shp_${++n}`; return (seed.rates ?? [{ rateId: 'rate_usps', carrier: 'USPS', serviceToken: 'usps_ground_advantage', serviceName: 'Ground Advantage', amountCents: 545, estimatedDays: 4 }]).map((r) => ({ ...r, shipmentId })) },
    async buyLabel({ rateId }) { guard('buyLabel'); const l: ShippoLabel = { transactionId: `txn_${++n}`, status: 'success', trackingNumber: `9400${n}`, trackingUrl: null, labelUrl: `https://labels.invalid/${n}.pdf`, rateId }; labels.set(l.transactionId, l); return l },
    async label(transactionId) { guard('label'); const l = labels.get(transactionId); if (!l) throw new ShippoError(404, 'NOT_FOUND'); return l },
    async voidLabel(transactionId) { guard('voidLabel'); const l = labels.get(transactionId); if (!l) throw new ShippoError(404, 'NOT_FOUND'); labels.set(transactionId, { ...l, status: 'refund_pending' }); return { refundId: `rf_${++n}`, status: 'queued' } },
    async track(carrier, trackingNumber) { guard('track'); return { carrier, trackingNumber, status: 'transit', statusDate: null, eta: null } },
  }
  return { client, calls, labels }
}
