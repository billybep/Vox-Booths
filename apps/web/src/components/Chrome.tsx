'use client'
import { SmoothScroll } from '../motion/SmoothScroll'
import type { ReactNode } from 'react'
import { Header, Footer, BottomNav, SiteLogoContext, type SiteLogo } from './Layout'
import { useRoute } from '../lib/router'
import { useT } from '../i18n'

/** Storefront header, footer and phone tab bar. Page titles come from each route's `metadata`. `logo`: the uploaded site
 *  logo from Marketplace Admin › Site images, or null for the built-in one. */
export function StoreChrome({ children, logo = null }: { children: ReactNode; logo?: SiteLogo | null }) {
  const { pathname, params } = useRoute()
  const productPage = pathname.startsWith('/product/'), t = useT()
  return <SiteLogoContext.Provider value={logo}>
    <SmoothScroll />
    <a className="vb-skip-link" href="#main">{t('nav.skip')}</a>
    <Header pathname={pathname} params={params} />
    {/* Product pages show a sticky buy bar on phones and tablets instead of the tab bar. */}
    <main id="main" tabIndex={-1} className={productPage ? 'max-lg:pb-[calc(76px+env(safe-area-inset-bottom))]' : ''}>{children}</main>
    <Footer />
    {!productPage && <BottomNav pathname={pathname} />}
  </SiteLogoContext.Provider>
}
