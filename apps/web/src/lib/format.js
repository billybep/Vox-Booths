// Money is always handled as integer cents. Display formatting only happens here.
const usdFormatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export const formatCents = (cents) => usdFormatter.format((Number(cents) || 0) / 100)

/** Converts a user-typed dollar amount ("12.5") into integer cents (1250). */
export const dollarsToCents = (value) => {
  const n = Number(String(value).replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}
export const centsToDollars = (cents) => ((Number(cents) || 0) / 100).toFixed(2)

export const slugify = (value) => String(value || '').trim().toLowerCase().normalize('NFKD')
  .replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/** `locale` is an Intl locale (useIntlLocale()); the default keeps the English format. */
export const formatDate = (iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }, locale = 'en-US') =>
  iso ? new Date(iso).toLocaleDateString(locale, opts) : ''

export const addBusinessDays = (date, days) => {
  const d = new Date(date)
  let added = 0
  while (added < days) {
    d.setDate(d.getDate() + 1)
    if (d.getDay() !== 0 && d.getDay() !== 6) added++
  }
  return d
}

/** "Mar 3–7" style delivery estimate: processing days + transit days. Other languages use Intl's own date range. */
export const arrivalWindow = (processingDays = [2, 4], transitDays = [2, 5], locale = 'en-US') => {
  const start = addBusinessDays(new Date(), processingDays[0] + transitDays[0])
  const end = addBusinessDays(new Date(), processingDays[1] + transitDays[1])
  const opts = { month: 'short', day: 'numeric' }
  if (locale !== 'en-US') return new Intl.DateTimeFormat(locale, opts).formatRange(start, end)
  const f = (d) => d.toLocaleDateString('en-US', opts)
  return `${f(start)}–${f(end)}`
}

/**
 * "2–4 business days" / "2–3 weeks". Arabic writes the range in words ("2 إلى 4"): a dash between two numbers is
 * reordered right to left and would read "4–2".
 */
export const processingLabel = ([min, max] = [2, 4], locale = 'en-US') => {
  const weeks = max >= 10
  const [a, b] = weeks ? [Math.round(min / 5), Math.round(max / 5)] : [min, max]
  if (locale.startsWith('ar')) return weeks ? `${a} إلى ${b} أسابيع` : `${a} إلى ${b} أيام عمل`
  return weeks ? `${a}–${b} weeks` : `${a}–${b} business days`
}

export const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(v || '').trim())
export const isZip = (v) => /^\d{5}(-\d{4})?$/.test(String(v || '').trim())
