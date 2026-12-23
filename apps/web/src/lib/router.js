'use client'
// Thin compatibility layer over Next.js navigation so page components stay framework-agnostic.
// Plain <a href> links are upgraded to client-side navigation by <LinkInterceptor /> (see components/Providers).
import { usePathname, useSearchParams, useRouter } from 'next/navigation'
import { useEffect } from 'react'
import { pageTransition } from '../motion/pageTransition'

let routerRef = null
export function useRouterBridge() {
  const router = useRouter()
  useEffect(() => { routerRef = router }, [router])
  return router
}

export function useRoute() {
  const pathname = usePathname() || '/'
  const params = useSearchParams() || new URLSearchParams()
  return { pathname, params, key: pathname + '?' + params.toString() }
}

export const href = (path) => path
export const navigate = (path, { replace = false, scroll = true } = {}) => {
  if (routerRef) replace ? routerRef.replace(path, { scroll }) : pageTransition(() => routerRef.push(path))
  else if (typeof window !== 'undefined') replace ? window.location.replace(path) : (window.location.href = path)
}

/** Matches "/shop/:slug" style patterns. Returns params or null. */
export const match = (pattern, pathname) => {
  const a = pattern.split('/').filter(Boolean), b = pathname.split('/').filter(Boolean)
  if (a.length !== b.length) return null
  const params = {}
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i])
    else if (a[i] !== b[i]) return null
  }
  return params
}

export const withQuery = (path, query) => {
  const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])).toString()
  return qs ? `${path}?${qs}` : path
}
