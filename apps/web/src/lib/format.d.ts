export function formatCents(cents: number | null | undefined): string
export function dollarsToCents(value: string | number): number
export function centsToDollars(cents: number | null | undefined): string
export function slugify(value: string | null | undefined): string
export function formatDate(iso: string | null | undefined, opts?: Intl.DateTimeFormatOptions, locale?: string): string
export function addBusinessDays(date: Date | string | number, days: number): Date
export function arrivalWindow(processingDays?: number[], transitDays?: number[], locale?: string): string
export function processingLabel(days?: number[], locale?: string): string
export function isEmail(value: unknown): boolean
export function isZip(value: unknown): boolean
