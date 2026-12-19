'use client'
// Web push on this browser (API: apps/api/src/routes/live.ts; service worker: public/sw.js). Used for "live now" alerts
// about followed makers and, for sellers, doorbell alerts. Nothing is read from browser APIs during render: callers use
// usePush() after mount.
import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { MessageKey } from '../i18n'

export type PushState = 'loading' | 'unsupported' | 'unavailable' | 'denied' | 'off' | 'on'

const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const keyBytes = (b64url: string) => {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4), raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}
async function registration() { return (await navigator.serviceWorker.getRegistration('/')) || navigator.serviceWorker.register('/sw.js', { scope: '/' }) }

/** Whether this browser gets VoxBooths notifications for the signed-in member, and the switch to change it. */
export function usePush(signedIn: boolean) {
  const [state, setState] = useState<PushState>('loading')
  const [busy, setBusy] = useState(false), [error, setError] = useState<MessageKey | ''>('')
  const [publicKey, setPublicKey] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      if (!supported()) return live && setState('unsupported')
      const cfg = await api.push.config().catch(() => null)
      if (!live) return
      if (!cfg?.enabled || !cfg.publicKey) return setState('unavailable')
      setPublicKey(cfg.publicKey)
      if (Notification.permission === 'denied') return setState('denied')
      const reg = await navigator.serviceWorker.getRegistration('/')
      const sub = await reg?.pushManager.getSubscription()
      if (live) setState(sub && signedIn ? 'on' : 'off')
    })().catch(() => live && setState('unavailable'))
    return () => { live = false }
  }, [signedIn])

  const enable = useCallback(async () => {
    if (!publicKey) return
    setBusy(true); setError('')
    try {
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') { setState(permission === 'denied' ? 'denied' : 'off'); return }
      const reg = await registration()
      await navigator.serviceWorker.ready
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
      const json = sub.toJSON()
      await api.push.subscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } })
      setState('on')
    } catch (e: any) {
      setError(e?.code === 'FEATURE_UNAVAILABLE' || e?.code === 'PUSH_UNAVAILABLE' ? 'push.unavailable' : 'push.onFailed')
    } finally { setBusy(false) }
  }, [publicKey])

  const disable = useCallback(async () => {
    setBusy(true); setError('')
    try {
      const reg = await navigator.serviceWorker.getRegistration('/')
      const sub = await reg?.pushManager.getSubscription()
      if (sub) { await api.push.unsubscribe(sub.endpoint).catch(() => {}); await sub.unsubscribe() }
      setState('off')
    } catch { setError('push.offFailed') } finally { setBusy(false) }
  }, [])

  return { state, busy, error, enable, disable }
}

/** Dictionary keys for each state (src/i18n/en.ts). */
export const PUSH_STATE_TEXT: Record<PushState, MessageKey> = {
  loading: 'push.loading',
  unsupported: 'push.unsupported',
  unavailable: 'push.unavailable',
  denied: 'push.denied',
  off: 'push.off',
  on: 'push.on',
}
