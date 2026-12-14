// Payout hold for new sellers (Product Audit WP5/WP10). While Marketplace Admin has the hold switched on, a shop's
// Stripe transfers wait until `days` days after its first paid sale. The transfer stays a pending
// seller_transfer_operations row (last_error_code PAYOUT_HOLD), exactly like a transfer that waits for Connect
// onboarding, and transfer recovery (the operator command src/jobs/recover-transfers.ts; there is no scheduler) sends
// it on its first run after the hold ends. Nothing is cancelled, re-priced or pooled: the
// amount and destination are frozen when the transfer is queued, and Stripe Connect still sends it (brief §6 rule 4).
// Switching the hold off releases every held transfer on the next recovery run. Changing the setting never touches a
// transfer that is already in flight or sent.

export const PAYOUT_HOLD_LIMITS = { minDays: 1, maxDays: 60 } as const
export const PAYOUT_HOLD_CODE = 'PAYOUT_HOLD'
export interface PayoutHoldSetting { enabled: boolean; days: number }

/** The stored setting, made safe: anything malformed means "off". */
export function readPayoutHold(value: unknown): PayoutHoldSetting {
  const v = value as any
  const days = Number.isInteger(v?.days) ? Math.min(Math.max(v.days, PAYOUT_HOLD_LIMITS.minDays), PAYOUT_HOLD_LIMITS.maxDays) : 14
  return { enabled: v?.enabled === true, days }
}

/** Field errors for PUT /api/admin/settings `payoutHold` (empty when valid). */
export function payoutHoldErrors(value: unknown): { field: string; message: string }[] {
  const v = value as any
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.enabled !== 'boolean') return [{ field: 'payoutHold', message: 'Choose whether new-seller payouts are held' }]
  if (!Number.isInteger(v.days) || v.days < PAYOUT_HOLD_LIMITS.minDays || v.days > PAYOUT_HOLD_LIMITS.maxDays)
    return [{ field: 'payoutHold.days', message: `Enter a whole number of days from ${PAYOUT_HOLD_LIMITS.minDays} to ${PAYOUT_HOLD_LIMITS.maxDays}` }]
  return []
}

/** When a shop's hold ends (ISO), or null when there is no hold: switched off, or no paid sale yet. */
export function payoutHoldUntil(firstPaidSaleAt: string | Date | null | undefined, setting: PayoutHoldSetting): string | null {
  if (!setting.enabled || firstPaidSaleAt == null) return null
  const start = new Date(firstPaidSaleAt).getTime()
  if (!Number.isFinite(start)) return null
  return new Date(start + setting.days * 86_400_000).toISOString()
}

/** Whether a transfer for this shop must wait at `now`. */
export const payoutHeld = (until: string | null, now: number) => until != null && now < Date.parse(until)
