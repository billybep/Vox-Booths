'use client'
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { DEFAULT_LOCALE, LOCALE_COOKIE, dirOf, intlLocale, type Locale } from './config'
import type { MessageKey } from './en'
import { plural, translate, translateRich, type PluralKey } from './translate'

const LocaleContext = createContext<Locale>(DEFAULT_LOCALE)

/** `locale` comes from the server (cookie), so the first render already matches the HTML. */
export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>
}

export const useLocale = () => useContext(LocaleContext)

export interface Translate {
  /** t('key', { name }) in the current language; falls back to English for a missing entry. */
  (key: MessageKey, vars?: Record<string, string | number>): string
  /** t.n('unit.items', 3): the right plural form, `{count}` filled in. */
  n(base: PluralKey, count: number, vars?: Record<string, string | number>): string
  /** t.rich('key', { name: <bdi>{name}</bdi> }): placeholders may be React nodes. */
  rich(key: MessageKey, vars: Record<string, ReactNode>): ReactNode
}
export function useT(): Translate {
  const locale = useLocale()
  return useMemo(() => Object.assign((key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars), {
    n: (base: PluralKey, count: number, vars?: Record<string, string | number>) => plural(locale, base, count, vars),
    rich: (key: MessageKey, vars: Record<string, ReactNode>) => translateRich(locale, key, vars),
  }), [locale])
}
export const useDir = () => dirOf(useLocale())

/** A text arrow (→) that points the reading way: it flips in Arabic. */
export function TextArrow({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={'inline-block rtl:-scale-x-100 ' + className}>→</span>
}
/** Class for icons that point the reading way (arrows, chevrons): mirrored in Arabic. */
export const flipRtl = 'rtl:-scale-x-100'
/** Intl locale for numbers and dates in the current language. */
export const useIntlLocale = () => intlLocale(useLocale())

/** Saves the choice for a year and reloads, so the server renders the page in the new language and direction. */
export function changeLocale(next: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`
  window.location.reload()
}
export { translate, plural }
export type { Locale, MessageKey, PluralKey }
