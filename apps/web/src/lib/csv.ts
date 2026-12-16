// CSV export of data the page already shows. Amounts come from the API as integer cents and are only
// formatted here (no calculation). Cells that start with = + - @ or a tab are prefixed with ' so that
// spreadsheet apps never run them as formulas.

export type CsvColumn<T> = [header: string, value: (row: T) => unknown]

export function centsToDollars(cents: unknown): string {
  if (!Number.isInteger(cents)) return ''
  const n = cents as number, abs = Math.abs(n)
  return (n < 0 ? '-' : '') + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0')
}

export function csvCell(v: unknown): string {
  let s = v == null ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

export function toCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const lines = [columns.map(([h]) => csvCell(h)).join(',')]
  for (const r of rows) lines.push(columns.map(([, f]) => csvCell(f(r))).join(','))
  return '﻿' + lines.join('\r\n') + '\r\n'
}

export function csvFileName(prefix: string, now = new Date()): string {
  return `${prefix}-${now.toISOString().slice(0, 10)}.csv`
}

export function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const day = (iso: unknown) => (typeof iso === 'string' ? iso.slice(0, 10) : '')

export const SELLER_ORDER_COLUMNS: CsvColumn<any>[] = [
  ['Order', (o) => o.id], ['Date', (o) => day(o.createdAt)], ['Status', (o) => o.status],
  ['Delivery', (o) => o.delivery], ['Buyer', (o) => o.buyer?.name], ['Buyer email', (o) => o.buyer?.email],
  ['Items', (o) => (o.items || []).map((l: any) => `${l.quantity} x ${l.title}${l.variant ? ` (${l.variant})` : ''}`).join('; ')],
  ['Items total', (o) => centsToDollars(o.subtotalCents)], ['Shipping', (o) => centsToDollars(o.shippingCents)],
  ['Tax', (o) => centsToDollars(o.taxCents)], ['Platform fee', (o) => centsToDollars(o.platformFeeCents)],
  ['Shipping label', (o) => centsToDollars(o.labelCostCents ?? 0)], ['Payout', (o) => centsToDollars(o.payoutCents)],
  ['Carrier', (o) => o.carrier], ['Tracking', (o) => o.tracking],
]

// One row per shop order, so multi-vendor orders stay readable.
export function adminOrderRows(orders: any[]): any[] {
  return orders.flatMap((o) => (o.vendorOrders?.length ? o.vendorOrders : [null]).map((v: any) => ({ o, v })))
}
export const ADMIN_ORDER_COLUMNS: CsvColumn<any>[] = [
  ['Order', (r) => r.o.id], ['Date', (r) => day(r.o.createdAt)], ['Payment', (r) => r.o.payment?.status],
  ['Buyer', (r) => r.o.contact?.fullName], ['Buyer email', (r) => r.o.email], ['Order total', (r) => centsToDollars(r.o.totalCents)],
  ['Shop order', (r) => r.v?.id], ['Shop', (r) => r.v?.shop?.name], ['Shop status', (r) => r.v?.status],
  ['Shop items', (r) => centsToDollars(r.v?.subtotalCents)], ['Shop shipping', (r) => centsToDollars(r.v?.shippingCents)],
  ['Shop tax', (r) => centsToDollars(r.v?.taxCents)], ['Platform fee', (r) => centsToDollars(r.v?.platformFeeCents)],
  ['Seller payout', (r) => centsToDollars(r.v?.payoutCents)],
]
