'use client'
import type { ReactNode } from 'react'
import { LocaleProvider } from '../i18n'

/** My Shop Dashboard, Marketplace Admin and staff setup stay in English, left to right, whatever the storefront language. */
export function EnglishOnly({ children }: { children: ReactNode }) {
  return <LocaleProvider locale="en"><div lang="en" dir="ltr" className="contents">{children}</div></LocaleProvider>
}
