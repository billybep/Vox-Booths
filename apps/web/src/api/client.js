// HTTP client for the VoxBooths REST API.
// - Access token kept in memory only; refresh token lives in an httpOnly cookie set by the API.
// - On 401 the client tries one silent refresh, then retries the request.
// - Every error is normalised to ApiError { status, code, message, details }.
import { config } from '../config'

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

let accessToken = null
const listeners = new Set()
let generation = 0, signedOut = false, refreshing = null, controller = null
const FENCE = 'voxbazaar-auth-signout-v1'
const storedFence = () => { try { return typeof window !== 'undefined' ? window.localStorage.getItem(FENCE) || '' : '' } catch { return '' } }
let observedFence = storedFence()
const invalidate = () => { generation++; signedOut = true; accessToken = null; controller?.abort(); listeners.forEach(fn => fn()) }
const syncFence = () => { const next = storedFence(); if (next !== observedFence) { observedFence = next; invalidate() } }
const channel = typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function' ? new window.BroadcastChannel('voxbazaar-auth-v1') : null
if (channel) channel.onmessage = e => { if (e.data?.type === 'signout') { observedFence = storedFence(); invalidate() } }
if (typeof window !== 'undefined') window.addEventListener('storage', e => { if (e.key === FENCE) syncFence() })
const exclusive = fn => typeof navigator !== 'undefined' && navigator.locks?.request ? navigator.locks.request('voxbazaar-auth-refresh', fn) : fn()
export const tokenStore = { get: () => accessToken, set: t => { accessToken = t || null }, onAuthLost: fn => { listeners.add(fn); return () => listeners.delete(fn) } }
export const authGeneration = () => generation
export function beginAuthentication() { syncFence(); generation++; controller?.abort(); signedOut = true; accessToken = null; return { generation, fence: observedFence } }
export function acceptAuthentication(data, ticket) {
 syncFence()
 if (ticket.generation !== generation || ticket.fence !== observedFence) throw new ApiError(409, 'STALE_AUTH_RESULT', 'Sign-in was superseded. Please sign in again.')
 signedOut = false; accessToken = data.accessToken
}
export async function refreshSession() {
 syncFence(); if (signedOut) return false
 if (refreshing) return refreshing
 const ticket = { generation, fence: observedFence }
 const operation = exclusive(async () => {
  syncFence(); if (signedOut || ticket.generation !== generation || ticket.fence !== observedFence) return false
  const abort = new AbortController(); controller = abort
  try {
   const response = await fetch(config.apiUrl + '/api/auth/refresh', { method: 'POST', credentials: 'include', cache: 'no-store', signal: abort.signal })
   if (!response.ok) throw new Error('refresh failed')
   const body = await response.json(); syncFence()
   if (signedOut || ticket.generation !== generation || ticket.fence !== observedFence) return false
   accessToken = body.data.accessToken; return true
  } finally { if (controller === abort) controller = null }
 }).catch(() => { if (ticket.generation === generation) { accessToken = null; listeners.forEach(fn => fn()) } return false })
 refreshing = operation
 try { return await operation } finally { if (refreshing === operation) refreshing = null }
}
export async function logoutSession() {
 invalidate()
 observedFence = String(Date.now()) + ':' + Math.random().toString(36).slice(2) // Coordination marker, never a credential.
 try { if (typeof window !== 'undefined') window.localStorage.setItem(FENCE, observedFence) } catch { /* Server revocation remains authoritative. */ }
 channel?.postMessage({ type: 'signout' })
 try { return await exclusive(async () => {
  const response = await fetch(config.apiUrl + '/api/auth/logout', { method: 'POST', credentials: 'include', cache: 'no-store' })
  if (!response.ok) throw new ApiError(response.status, 'LOGOUT_FAILED', 'Sign-out could not be confirmed. Retry before leaving a shared device.')
  return { signedOut: true }
 }) } catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(0, 'NETWORK_ERROR', 'Sign-out could not reach VoxBooths. Retry before leaving a shared device.') }
}
export async function request(method, path, { body, query, auth = true, retry = true, signal, headers: extraHeaders } = {}) {
  const url = new URL(config.apiUrl + path, typeof window === "undefined" ? "http://localhost" : window.location.origin)
  if (query) Object.entries(query).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, Array.isArray(v) ? v.join(',') : v) })
  const headers = { Accept: 'application/json', ...extraHeaders }
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json'
  if (auth && accessToken) headers.Authorization = 'Bearer ' + accessToken

  let res
  try {
    res = await fetch(url, { method, headers, credentials: 'include', signal, body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) })
  } catch (e) {
    if (e.name === 'AbortError') throw e
    throw new ApiError(0, 'NETWORK_ERROR', 'We could not reach VoxBooths. Check your connection and try again.')
  }

  const text = await res.text()
  const json = text ? safeJson(text) : null
  // STAFF_REAUTH means the Marketplace Admin staff session ended, not the ordinary sign-in: refreshing cannot fix it.
  if (res.status === 401 && auth && retry && path !== '/api/auth/refresh' && json?.error?.code !== 'STAFF_REAUTH') {
    if (await refreshSession()) return request(method, path, { body, query, auth, retry: false, signal, headers: extraHeaders })
  }
  if (!res.ok || json?.success === false) {
    const err = json?.error || {}
    throw new ApiError(res.status, err.code || 'HTTP_' + res.status, err.message || 'Something went wrong. Please try again.', err.details)
  }
  return json ? { data: json.data, meta: json.meta } : { data: null }
}

/** GET a file (e.g. a shipping label PDF) with the session; errors use the JSON envelope like request(). */
export async function requestBlob(path, { retry = true } = {}) {
  const url = new URL(config.apiUrl + path, typeof window === "undefined" ? "http://localhost" : window.location.origin)
  const headers = { Accept: 'application/pdf, application/json' }
  if (accessToken) headers.Authorization = 'Bearer ' + accessToken
  let res
  try { res = await fetch(url, { headers, credentials: 'include', cache: 'no-store' }) }
  catch { throw new ApiError(0, 'NETWORK_ERROR', 'We could not reach VoxBooths. Check your connection and try again.') }
  if (res.status === 401 && retry && await refreshSession()) return requestBlob(path, { retry: false })
  if (!res.ok) {
    const json = safeJson(await res.text())
    const err = json?.error || {}
    throw new ApiError(res.status, err.code || 'HTTP_' + res.status, err.message || 'Something went wrong. Please try again.', err.details)
  }
  return res.blob()
}

const safeJson = (t) => { try { return JSON.parse(t) } catch { return null } }

export const http = {
  get: (p, o) => request('GET', p, o).then((r) => r.data),
  list: (p, o) => request('GET', p, o),
  post: (p, body, o) => request('POST', p, { ...o, body }).then((r) => r.data),
  put: (p, body, o) => request('PUT', p, { ...o, body }).then((r) => r.data),
  patch: (p, body, o) => request('PATCH', p, { ...o, body }).then((r) => r.data),
  del: (p, o) => request('DELETE', p, o).then((r) => r.data),
  del: (p, o) => request('DELETE', p, o).then((r) => r.data),
}
