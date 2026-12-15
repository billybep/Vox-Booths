// Quick Open Your Shop (Product Audit WP3): a new seller gives only their name, email, password and a shop name. What
// they make and where they are (city and state) come later, from My Shop Dashboard › Booth settings. No migration:
// shops.city, shops.state and shops.category stay NOT NULL text, and '' means "not added yet". Older clients (the
// mobile app) that still send category, city and state keep working; those fields are validated when present.
// A shop cannot be approved, and so never appears publicly, until its city and state are set (brief §6 rule 7: buyers
// see city and state only, never a home address).
import { US_STATES, cityLooksLikeState, CITY_NOT_STATE_MESSAGE } from '@voxbazaar/shared'

export const LOCATION_REQUIRED = { code: 'LOCATION_REQUIRED', message: 'Add the shop’s city and state before approving it.' } as const

/** Optional shop details on POST /api/seller/applications: values to store ('' when absent) and field errors. */
export function applicationDetails(body: any): { category: string; city: string; state: string; details: { field: string; message: string }[] } {
  const details: { field: string; message: string }[] = []
  const category = typeof body?.category === 'string' ? body.category.trim().slice(0, 80) : ''
  const city = typeof body?.city === 'string' ? body.city.trim().slice(0, 80) : ''
  const state = typeof body?.state === 'string' ? body.state.trim() : ''
  if (body?.category != null && typeof body.category !== 'string') details.push({ field: 'category', message: 'Choose what you make' })
  if (state && !US_STATES[state]) details.push({ field: 'state', message: 'VoxBooths is open to US-based sellers at launch' })
  if (body?.state != null && typeof body.state !== 'string') details.push({ field: 'state', message: 'VoxBooths is open to US-based sellers at launch' })
  if (body?.city != null && typeof body.city !== 'string') details.push({ field: 'city', message: 'Enter your city' })
  else if (city && cityLooksLikeState(city)) details.push({ field: 'city', message: CITY_NOT_STATE_MESSAGE })
  return { category, city, state, details }
}

/** True when a shop has no usable public location yet. */
export const locationMissing = (shop: { city?: unknown; state?: unknown }) =>
  typeof shop.city !== 'string' || !shop.city.trim() || typeof shop.state !== 'string' || !US_STATES[shop.state as keyof typeof US_STATES]
