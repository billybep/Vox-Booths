import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import './globals.css'
import { Providers } from '../src/components/Providers'
import { themeInitScript } from '../src/lib/themeScript'
import { SPLASH_DEVICES, splashFile, splashMedia } from '../src/lib/splashScreens.mjs'
import { getLocale } from '../src/i18n/server'
import { dirOf } from '../src/i18n/config'
import { translate } from '../src/i18n/translate'

const site = process.env.NEXT_PUBLIC_SITE_URL || 'https://voxbazaar.com'

const baseMetadata: Metadata = {
  metadataBase: new URL(site),
  title: { default: 'VoxBooths · Discover something made different', template: '%s · VoxBooths' },
  description: 'Shop handmade, personalized and vintage goods from independent US makers, or open your own branded booth. Your Business. Your Booth. Your Marketplace.',
  openGraph: { siteName: 'VoxBooths', type: 'website' },
  // Installed web app on iPhone/iPad: full screen, VoxBooths name, and a launch screen per device (Android uses the manifest).
  appleWebApp: { capable: true, title: 'VoxBooths', statusBarStyle: 'default',
    startupImage: SPLASH_DEVICES.map(([w, h, r]) => ({ url: splashFile(w, h, r), media: splashMedia(w, h, r) })) },
}
// Title and description follow the reader's language (vb_lang); everything else is the same for both.
export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  if (locale === 'en') return baseMetadata
  return { ...baseMetadata, title: { default: translate(locale, 'meta.siteTitle'), template: '%s · VoxBooths' }, description: translate(locale, 'meta.siteDesc') }
}
export const viewport: Viewport = { themeColor: [{ media: '(prefers-color-scheme: light)', color: '#FFFFFF' }, { media: '(prefers-color-scheme: dark)', color: '#131417' }], width: 'device-width', initialScale: 1 }

// The buyer's language (vb_lang cookie) sets lang and dir on the server, so an Arabic page is right-to-left from the
// first paint. Reading the cookie makes pages render per request; the API data they show keeps its own short cache.
export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale()
  return <html lang={locale} dir={dirOf(locale)} suppressHydrationWarning>
    <head>
      {/* Sets data-theme before the first paint (src/lib/theme.ts). */}
      <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      {/* Arabic text uses IBM Plex Sans Arabic (Inter and Fraunces have no Arabic letters); loaded only for Arabic. */}
      {locale === 'ar' && <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet" />}
      <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600;9..144,700&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    </head>
    <body><Providers locale={locale}>{children}</Providers></body>
  </html>
}
