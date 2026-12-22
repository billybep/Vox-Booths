'use client'
import { Suspense, useEffect, type ReactNode } from 'react'
import { SessionProvider } from '../state/session'
import { CartProvider } from '../state/cart'
import { SavedProvider } from '../state/saved'
import { RecentProvider } from '../state/recent'
import { BagDrawerProvider } from './BagDrawer'
import { useRouterBridge } from '../lib/router'
import { LocaleProvider } from '../i18n'
import type { Locale } from '../i18n/config'
import { cardPhotoFor, pageTransition, usePageTransitionDone } from '../motion/pageTransition'

/** Upgrades plain internal <a href="/..."> clicks to client-side navigation, with a page transition where supported. */
function LinkInterceptor() {
  const router = useRouterBridge() as { push: (href: string) => void }
  usePageTransitionDone()
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a[href]')
      if (!a || a.getAttribute('target') || a.hasAttribute('download') || a.getAttribute('rel')?.includes('external')) return
      const href = a.getAttribute('href')
      if (!href || !href.startsWith('/') || href.startsWith('//')) return
      e.preventDefault()
      const [path, hash] = href.split('#')
      if (!path || path === window.location.pathname + window.location.search) { if (hash) document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' }); return }
      pageTransition(() => router.push(href), cardPhotoFor(a))
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [router])
  return null
}

export function Providers({ children, locale = 'en' }: { children: ReactNode; locale?: Locale }) {
  return <LocaleProvider locale={locale}><SessionProvider><CartProvider><SavedProvider><RecentProvider><BagDrawerProvider>
    <Suspense fallback={null}><LinkInterceptor /></Suspense>
    {children}
  </BagDrawerProvider></RecentProvider></SavedProvider></CartProvider></SessionProvider></LocaleProvider>
}
