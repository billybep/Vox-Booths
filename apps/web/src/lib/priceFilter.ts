// Shop All price filter. The UI takes dollars; the URL and the API use integer cents (CLAUDE.md rule 1). No floating point.
import { formatCents } from './format'
import { translate } from '../i18n/translate'
import type { Locale } from '../i18n/config'

/** The highest listing price the API accepts ($100,000). */
export const MAX_PRICE_CENTS = 10_000_000

/** '' → null (no limit). '25', '25.5', '$1,250.00' → integer cents. Anything else, or above $100,000, → undefined. */
export function parseDollars(input: string): number | null | undefined {
  const raw = input.trim()
  if (!raw) return null
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw.replace(/^\$\s*/, '').replace(/,/g, ''))
  if (!m) return undefined
  const cents = Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'))
  return cents <= MAX_PRICE_CENTS ? cents : undefined
}

/** A cents value from the URL, or undefined when it is missing or not a valid price. */
export function readCents(value: string | null): number | undefined {
  return value && /^\d{1,8}$/.test(value) && Number(value) <= MAX_PRICE_CENTS ? Number(value) : undefined
}

/** Cents back to what a person types: 2500 → '25', 2550 → '25.50'. */
export function centsToInput(cents: number | undefined): string {
  if (cents == null) return ''
  const dollars = Math.floor(cents / 100), rest = cents % 100
  return rest ? `${dollars}.${String(rest).padStart(2, '0')}` : String(dollars)
}

/** Label for the active-filter chip. */
export function priceLabel(min: number | undefined, max: number | undefined, locale: Locale = 'en'): string {
  if (min != null && max != null) return translate(locale, 'price.range', { min: formatCents(min), max: formatCents(max) })
  if (min != null) return translate(locale, 'price.andUp', { min: formatCents(min) })
  return translate(locale, 'price.upTo', { max: formatCents(max) })
}
