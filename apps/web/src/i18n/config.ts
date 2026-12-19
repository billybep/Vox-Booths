// Languages of the buyer storefront. The choice is kept in the vb_lang cookie so the server renders the page in that
// language and direction from the first byte (no flash). My Shop Dashboard and Marketplace Admin stay in English.
export type Locale = 'en' | 'ar'
export const DEFAULT_LOCALE: Locale = 'en'
export const LOCALE_COOKIE = 'vb_lang'
/** Each language is named in its own script (never a flag: a flag is a country, not a language). */
export const LOCALES: { code: Locale; name: string; dir: 'ltr' | 'rtl' }[] = [
  { code: 'en', name: 'English', dir: 'ltr' },
  { code: 'ar', name: 'العربية', dir: 'rtl' },
]
export const isLocale = (v: unknown): v is Locale => v === 'en' || v === 'ar'
export const dirOf = (l: Locale) => (l === 'ar' ? 'rtl' : 'ltr')
/** Number and date formatting: Arabic text with Western digits, as US prices and order numbers are shown. */
export const intlLocale = (l: Locale) => (l === 'ar' ? 'ar-u-nu-latn' : 'en-US')
