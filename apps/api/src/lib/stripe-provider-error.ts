/** What Stripe said when it refused a request: its error type, code, parameter and message, and the request id from the
 *  Request-Id header (the id Stripe's Dashboard logs use). Kept as evidence for Marketplace Admin; never used to decide a
 *  retry. Each field is checked against its own shape (the same shapes as the CHECKs in migration 0025) and dropped when
 *  it does not match. The message is Stripe's text with control characters and anything shaped like a key removed, cut
 *  to 500 characters. */
export interface ProviderError { type: string | null; code: string | null; param: string | null; message: string | null; requestId: string | null }

const KEY_LIKE = /\b(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9*]+|\bwhsec_[A-Za-z0-9*]+/g
const shaped = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : null)

export function providerError(body: unknown, requestId: string | null | undefined): ProviderError | null {
  const e: any = body && typeof body === 'object' ? (body as any).error : null
  const type = shaped(e?.type, /^[a-z_]{1,40}$/)
  const code = shaped(e?.code, /^[a-z0-9_.]{1,80}$/)
  const param = shaped(e?.param, /^[\][A-Za-z0-9_.]{1,120}$/)
  let message: string | null = null
  if (typeof e?.message === 'string') {
    const clean = e.message.replace(KEY_LIKE, '[redacted]').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
    message = clean ? Array.from(clean).slice(0, 500).join('') : null
  }
  const id = shaped(requestId, /^req_[A-Za-z0-9_]{1,80}$/)
  return type || code || param || message || id ? { type, code, param, message, requestId: id } : null
}
