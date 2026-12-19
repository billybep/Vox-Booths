'use client'
import { Suspense, useEffect } from 'react'
import { SessionProvider } from '../state/session'
import { CartProvider } from '../state/cart'
import { SavedProvider } from '../state/saved'
import { useRouterBridge } from '../lib/router'
import { LocaleProvider } from '../i18n'

/** Upgrades plain internal <a href="/..."> clicks to client-side navigation. */
function LinkInterceptor() {
  const router = useRouterBridge()
  useEffect(() => {
    const onClick = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = e.target.closest?.('a[href]')
      if (!a || a.target || a.hasAttribute('download') || a.getAttribute('rel')?.includes('external')) return
      const href = a.getAttribute('href')
      if (!href || !href.startsWith('/') || href.startsWith('//')) return
      e.preventDefault()
      const [path, hash] = href.split('#')
      if (!path || path === window.location.pathname + window.location.search) { if (hash) document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' }); return }
      router.push(href)
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [router])
  return null
}

export function Providers({ children, locale = 'en' }) {
  return <LocaleProvider locale={locale}><SessionProvider><CartProvider><SavedProvider>
    <Suspense fallback={null}><LinkInterceptor /></Suspense>
    {children}
  </SavedProvider></CartProvider></SessionProvider></LocaleProvider>
}
