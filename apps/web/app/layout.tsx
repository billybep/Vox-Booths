import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import './globals.css'
import { Providers } from '../src/components/Providers'
import { themeInitScript } from '../src/lib/themeScript'
import { SPLASH_DEVICES, splashFile, splashMedia } from '../src/lib/splashScreens.mjs'

const site = process.env.NEXT_PUBLIC_SITE_URL || 'https://voxbazaar.com'

export const metadata: Metadata = {
  metadataBase: new URL(site),
  title: { default: 'VoxBooths · Discover something made different', template: '%s · VoxBooths' },
  description: 'Shop handmade, personalized and vintage goods from independent US makers, or open your own branded booth. Your Business. Your Booth. Your Marketplace.',
  openGraph: { siteName: 'VoxBooths', type: 'website' },
  // Installed web app on iPhone/iPad: full screen, VoxBooths name, and a launch screen per device (Android uses the manifest).
  appleWebApp: { capable: true, title: 'VoxBooths', statusBarStyle: 'default',
    startupImage: SPLASH_DEVICES.map(([w, h, r]) => ({ url: splashFile(w, h, r), media: splashMedia(w, h, r) })) },
}
export const viewport: Viewport = { themeColor: [{ media: '(prefers-color-scheme: light)', color: '#FFFFFF' }, { media: '(prefers-color-scheme: dark)', color: '#131417' }], width: 'device-width', initialScale: 1 }

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" suppressHydrationWarning>
    <head>
      {/* Sets data-theme before the first paint (src/lib/theme.ts). */}
      <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600;9..144,700&family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    </head>
    <body><Providers>{children}</Providers></body>
  </html>
}
