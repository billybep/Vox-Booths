'use client'
// Security check (Cloudflare Turnstile) on sign-in and sign-up. The API says whether it is on and which public site key to
// use (GET /api/auth/captcha), so it is switched on in one place (the API's TURNSTILE_* settings). When the API has it off,
// or is an older version without the route, nothing is shown and the forms work as before.
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { useLocale, useT } from '../i18n'

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface Turnstile {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string
  reset: (id?: string) => void
  remove: (id?: string) => void
}
declare global { interface Window { turnstile?: Turnstile } }

let loading: Promise<Turnstile> | null = null
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT_URL; script.async = true; script.defer = true
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load')))
    script.onerror = () => { loading = null; reject(new Error('Turnstile did not load')) }
    document.head.appendChild(script)
  })
  return loading
}

export interface CaptchaState {
  /** True while the API's answer is pending, or the check is on and has no passing token yet. */
  blocking: boolean
  /** The token to send as captchaToken, or undefined when no check is needed. */
  token: string | undefined
  /** Tokens are single use: call after every submit that did not sign the user in. */
  reset: () => void
  element: React.ReactNode
}

export function useCaptcha(): CaptchaState {
  const tr = useT(), locale = useLocale()
  const [siteKey, setSiteKey] = useState<string | null | undefined>(undefined)
  const [token, setToken] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const box = useRef<HTMLDivElement | null>(null)
  const widget = useRef<string | null>(null)

  useEffect(() => {
    let live = true
    api.auth.captcha()
      .then((c: { provider: string | null; siteKey: string | null }) => { if (live) setSiteKey(c?.provider === 'turnstile' && c.siteKey ? c.siteKey : null) })
      .catch(() => { if (live) setSiteKey(null) })
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!siteKey || !box.current) return
    let live = true
    loadTurnstile().then((t) => {
      if (!live || !box.current) return
      widget.current = t.render(box.current, {
        sitekey: siteKey,
        action: 'auth',
        ...(locale !== 'en' ? { language: locale } : {}),
        callback: (value: string) => { setToken(value); setFailed(false) },
        'expired-callback': () => setToken(null),
        'error-callback': () => { setToken(null); setFailed(true) },
      })
    }).catch(() => { if (live) setFailed(true) })
    return () => { live = false; if (widget.current) window.turnstile?.remove(widget.current); widget.current = null }
  }, [siteKey, locale])

  const reset = useCallback(() => {
    if (!siteKey) return
    setToken(null)
    if (widget.current) window.turnstile?.reset(widget.current)
  }, [siteKey])

  const element = siteKey ? <div className="vx-field" data-testid="captcha">
    <div ref={box} />
    {failed && <small className="vx-error-inline" role="alert">{tr('captcha.failed')}</small>}
  </div> : null

  return { blocking: siteKey === undefined || (!!siteKey && !token), token: siteKey && token ? token : undefined, reset, element }
}
