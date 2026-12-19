'use client'
import { createContext, useCallback, useContext, type ReactNode } from 'react'
import { DEFAULT_LOCALE, LOCALE_COOKIE, intlLocale, type Locale } from './config'
import { en, type MessageKey } from './en'
import { ar } from './ar'

const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = { en, ar }
const LocaleContext = createContext<Locale>(DEFAULT_LOCALE)

/** `locale` comes from the server (cookie), so the first render already matches the HTML. */
export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>
}

export const useLocale = () => useContext(LocaleContext)

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string
export function translate(locale: Locale, key: MessageKey, vars?: Record<string, string | number>) {
  const text = DICTIONARIES[locale][key] ?? en[key] ?? key
  return vars ? text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m)) : text
}
/** t('key', { name }) in the current language; falls back to English for a missing entry. */
export function useT(): Translate {
  const locale = useLocale()
  return useCallback((key, vars) => translate(locale, key, vars), [locale])
}
/** Intl locale for numbers and dates in the current language. */
export const useIntlLocale = () => intlLocale(useLocale())

/** Saves the choice for a year and reloads, so the server renders the page in the new language and direction. */
export function changeLocale(next: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`
  window.location.reload()
}
export type { Locale, MessageKey }
