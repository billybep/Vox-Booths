// Payment requests fail closed and use bounded timeouts. Email and media retain
// their existing local-development fallbacks.
import { S3Client } from 'bun'
import { uploadDirectoryFromUrl, localMediaName, writeLocalMedia } from './media-path'
import { env } from './env'
import { STRIPE_API_VERSION, assertStripeTestConfig } from './stripe-test-config'
import { validConnectCreation, CONNECT_ACCOUNTS_PATH } from './connect-policy'
import {connectDispatchPermitted,type ConnectDispatchWindow} from './connect-recovery-policy'
import { validIntentCreation } from './stripe-payment-profile'
import { providerError, type ProviderError } from './stripe-provider-error'
import { fail, ApiError } from './http'
import { mailLayout, mailSubject } from './mail-html'
import { sendResendEmail } from './resend'

// ---------------- Stripe (REST, no SDK) ----------------
const form = (obj: Record<string, any>, prefix = ''): string[] =>
  Object.entries(obj).flatMap(([k, v]) => {
    const key = prefix ? `${prefix}[${k}]` : k
    if (v === undefined || v === null) return []
    if (typeof v === 'object') return form(v, key)
    return [`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`]
  })

export const stripeEnabled = () => !!env.stripeSecretKey

export interface StripeRequestOptions { idempotencyKey?: string; timeoutMs?: number; legacyPaymentIntent?: true; connectDispatch?:ConnectDispatchWindow; beforeConnectDispatch?:()=>Promise<ConnectDispatchWindow>; connectIdentity?: {platformAccountId:string;apiVersion:string;credentialDigest:string} }
export class StripeRequestError extends ApiError {
  readonly stripeRequestOutcome = 'unknown' as const
  httpStatus?:number; shouldRetry?:boolean; retryAfterMs?:number
  /** Stripe's own error details for a response it refused (lib/stripe-provider-error.ts); evidence only. */
  providerError?:ProviderError|null
  constructor(public uncertain: boolean, public safeCode: string, info: {httpStatus?:number;shouldRetry?:boolean;retryAfterMs?:number;providerError?:ProviderError|null} = {}) {
    super(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider request could not be confirmed.')
    Object.assign(this,info)
  }
}
// API v2 paths (/v2/...) take a JSON body; their GET arrays use indexed keys (include[0]=...), as Stripe's SDKs send them.
const V2_PATH = /^\/v2\/[a-z_]+(?:\/[A-Za-z0-9_]+)+$/
export async function stripe(path: string, params: Record<string, any> = {}, method = 'POST', options: StripeRequestOptions = {}) {
  let encoded:string,controller:AbortController,timeout:ReturnType<typeof setTimeout>
  const v2 = path.startsWith('/v2/'), connectCreation = path === CONNECT_ACCOUNTS_PATH && method === 'POST'
  try {
    if (!stripeEnabled()) fail(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured.')
    if (env.paymentSafetyEnabled !== true) fail(503, 'PAYMENT_SAFETY_DISABLED', 'Payment safety is not activated.')
    try { assertStripeTestConfig(env) } catch { fail(503, 'STRIPE_TEST_CONFIGURATION_REQUIRED', 'Stripe Test Mode configuration is not verified.') }
    // Stripe refuses Accounts v1 creation for this platform; a v1 POST is never sent.
    if(path==='/accounts'&&method==='POST')fail(409,'CONNECT_RECONCILIATION_REQUIRED','Connect accounts are created only through Accounts v2.')
    if(v2&&!V2_PATH.test(path))
      fail(409,'STRIPE_REQUEST_REFUSED','This provider request is not permitted.')
    if(connectCreation&&!validConnectCreation(params,options.idempotencyKey))
      fail(409,'CONNECT_RECONCILIATION_REQUIRED','Connect creation identity is required.')
    if(connectCreation&&(!connectDispatchPermitted(options.connectDispatch)||typeof options.beforeConnectDispatch!=='function'))
      fail(409,'CONNECT_DISPATCH_EXPIRED','The Connect dispatch lease or safe replay window is unavailable.')
    const creation = path === '/payment_intents' && method === 'POST'
    if ((options.legacyPaymentIntent && !creation) || (creation && !validIntentCreation(params, options.idempotencyKey, options.legacyPaymentIntent === true)))
      fail(409, 'PAYMENT_RECONCILIATION_REQUIRED', 'This payment request requires review.')
    if (options.idempotencyKey && (options.idempotencyKey.length > 255 || /[\r\n]/.test(options.idempotencyKey)))
      throw new StripeRequestError(false, 'INVALID_IDEMPOTENCY_KEY')
    if(options.connectIdentity&&(options.connectIdentity.platformAccountId!==env.stripeTestAccountId||options.connectIdentity.apiVersion!==STRIPE_API_VERSION||options.connectIdentity.credentialDigest!==env.stripeTestCredentialDigest))
      fail(503,'STRIPE_TEST_CONFIGURATION_REQUIRED','Stripe Test Mode configuration changed before dispatch.')
    encoded = v2 && method !== 'GET' ? JSON.stringify(params) : form(params).join('&')
    controller = new AbortController()
    timeout = setTimeout(() => controller.abort(), Math.max(1, Math.min(30_000, options.timeoutMs ?? 8000)))
  } catch(e) {
    // This boundary ends before fetch is invoked. A fetch/parse error can never acquire this tag.
    const error=e instanceof ApiError?e:new ApiError(503,'STRIPE_REQUEST_NOT_SENT','The provider request could not be initialized.')
    Object.defineProperty(error,'stripeRequestOutcome',{value:'not_sent',configurable:true})
    throw error
  }
  try {
    if(connectCreation){
      // From this boundary onward a committed intent may exist, even when the response is lost.
      const window=await options.beforeConnectDispatch!()
      if(!connectDispatchPermitted(window))throw new StripeRequestError(true,'CONNECT_DISPATCH_EXPIRED')
      if(options.connectIdentity&&(options.connectIdentity.platformAccountId!==env.stripeTestAccountId||options.connectIdentity.apiVersion!==STRIPE_API_VERSION||options.connectIdentity.credentialDigest!==env.stripeTestCredentialDigest))
        throw new StripeRequestError(true,'CONNECT_CONFIGURATION_CHANGED_AFTER_INTENT')
    }
    const headers: Record<string,string> = { Authorization: `Bearer ${env.stripeSecretKey}`, 'Content-Type': v2 ? 'application/json' : 'application/x-www-form-urlencoded' }
    if (!options.legacyPaymentIntent) headers['Stripe-Version'] = STRIPE_API_VERSION
    if (method === 'POST' && options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey
    const url = 'https://api.stripe.com' + (v2 ? '' : '/v1') + path + (method === 'GET' && encoded ? '?' + encoded : '')
    const res = await fetch(url, { method, headers, signal: controller.signal, body: method === 'GET' ? undefined : encoded })
    let data: any
    try { data = await res.json() } catch { throw new StripeRequestError(true, 'INVALID_PROVIDER_RESPONSE') }
    if (!res.ok) {
      const code = String(data?.error?.code || 'PROVIDER_REJECTED').toUpperCase()
      const retry=res.headers.get('Stripe-Should-Retry'),after=res.headers.get('Retry-After')
      const retryAfterMs=after&&/^\d+$/.test(after)?Number(after)*1000:after?Math.max(0,Date.parse(after)-Date.now()):undefined
      throw new StripeRequestError(res.status >= 500 || [408,409,429].includes(res.status), /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'PROVIDER_REJECTED',
        {httpStatus:res.status,shouldRetry:retry==='true'?true:retry==='false'?false:undefined,retryAfterMs,providerError:providerError(data,res.headers.get('Request-Id'))})
    }
    return data
  } catch(e) {
    if (e instanceof StripeRequestError) throw e
    throw new StripeRequestError(true, controller.signal.aborted ? 'PROVIDER_TIMEOUT' : 'PROVIDER_CONNECTION_ERROR')
  } finally {clearTimeout(timeout)}
}
/** Platform endpoint ("Your account" events) signature. */
export async function verifyStripeSignature(payload: string, header: string | null, secret = env.stripeWebhookSecret) {
  if (!secret || !header) return false
  const parts = header.split(',').map(p => p.trim())
  const timestamps = parts.filter(p => p.startsWith('t=')).map(p => p.slice(2))
  const signatures = parts.filter(p => p.startsWith('v1=')).map(p => p.slice(3)).filter(s => /^[0-9a-f]{64}$/i.test(s))
  if (timestamps.length !== 1 || !/^\d+$/.test(timestamps[0] || '') || !signatures.length) return false
  const t = timestamps[0]!, seconds = Number(t)
  if (!Number.isSafeInteger(seconds) || Math.abs(Date.now()/1000 - seconds) > 300) return false
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name:'HMAC', hash:'SHA-256' }, false, ['verify'])
  const data = new TextEncoder().encode(`${t}.${payload}`)
  for (const sig of signatures) if (await crypto.subtle.verify('HMAC', key, Buffer.from(sig,'hex'), data)) return true
  return false
}
/** Which Stripe endpoint signed a delivery. Stripe sends connected-account events (a seller's `account.updated`) to a
 *  separate "Connected accounts" endpoint with its own signing secret, STRIPE_CONNECT_WEBHOOK_SECRET (optional). */
export async function verifyStripeWebhook(payload: string, header: string | null): Promise<'platform' | 'connect' | null> {
  if (await verifyStripeSignature(payload, header)) return 'platform'
  if (env.stripeConnectWebhookSecret && await verifyStripeSignature(payload, header, env.stripeConnectWebhookSecret)) return 'connect'
  return null
}

// ---------------- Email (Resend) ----------------
export async function sendMail(to: string, rawSubject: string, html: string) {
  const subject = mailSubject(rawSubject)
  if (!env.resendApiKey) { console.log(`[mail:dev] to=${to} subject="${subject}"`); return }
  // A mail failure never fails the request that sent it. The log holds the event and provider status only: no
  // recipient, subject, body or provider response text.
  const result = await sendResendEmail({ from: env.mailFrom, to, subject, html }, { apiKey: env.resendApiKey })
  if (result.kind !== 'sent') console.error(JSON.stringify({ event: 'mail_send_failed', status: result.status }))
}
// mailLayout lives in mail-html.ts so the mail worker can use it without this module's configuration.
export { mailLayout }

// ---------------- Media storage (S3 / Cloudflare R2, or local disk) ----------------
const s3 = env.s3.bucket ? new S3Client({ bucket: env.s3.bucket, endpoint: env.s3.endpoint || undefined, accessKeyId: env.s3.accessKeyId, secretAccessKey: env.s3.secretAccessKey }) : null
export const UPLOAD_DIR = uploadDirectoryFromUrl(new URL('../../uploads/', import.meta.url))

export async function storeFile(file: File, keyName: string) {
  const local = localMediaName(keyName)
  if (s3) {
    await s3.write(keyName, file, { type: file.type })
    return `${env.s3.publicBaseUrl}/${keyName}`
  }
  await writeLocalMedia(UPLOAD_DIR, local, file)
  return `${env.publicUrl}/uploads/${local}`
}
