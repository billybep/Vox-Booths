// Platform defaults used when the settings table has no row for a key. No imports, so offline tools
// (for example the demo seed builder) can use the same values without opening a database connection.
export const DEFAULT_SETTINGS = {
  platformFeeRate: 0.05,
  foundingQuota: 100,
  homeBanner: { enabled: false, title: '', body: '', linkText: '', linkUrl: '' },
  featuredShopIds: [] as string[],
  featuredProductIds: [] as string[],
  /** Scheduled featured slots (lib/featured-schedule.ts): { kind, targetId, startsAt, endsAt }[]. */
  featuredSchedule: [] as { kind: 'shop' | 'product'; targetId: string; startsAt: string; endsAt: string }[],
  /** New-seller payout hold (lib/payout-hold.ts). Off by default. */
  payoutHold: { enabled: false, days: 14 },
  fallbackTaxRates: { VA: 0.06, MD: 0.06, DC: 0.06, NC: 0.07, PA: 0.06, VT: 0.06, TX: 0.0825, NY: 0.08875, CA: 0.0725, TN: 0.0925, OR: 0, ME: 0.055, AK: 0, DE: 0, MT: 0, NH: 0 } as Record<string, number>,
}
export type Settings = typeof DEFAULT_SETTINGS
