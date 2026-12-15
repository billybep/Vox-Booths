// Listing rules that depend on the listing's state (Product Audit WP4 photo rules). Pure, so they are unit tested.
import { MIN_LISTING_PHOTOS } from '@voxbazaar/shared'

/**
 * The photo rule for a save. Publishing needs MIN_LISTING_PHOTOS photos; a draft needs only one (checked elsewhere).
 * A listing that was already published with fewer photos (before this rule) stays published and may keep what it has,
 * but may not drop more: it needs min(MIN_LISTING_PHOTOS, the photos it had). Returns the 422 message, or null.
 */
export function publishPhotoProblem(status: string, photoCount: number, base?: { status?: string; images?: unknown[] | null } | null): string | null {
  if (status !== 'published' || photoCount === 0) return null
  const had = base?.status === 'published' && Array.isArray(base.images) ? base.images.length : 0
  const needed = had > 0 ? Math.min(MIN_LISTING_PHOTOS, had) : MIN_LISTING_PHOTOS
  if (photoCount >= needed) return null
  return `Add at least ${MIN_LISTING_PHOTOS} photos to publish (you have ${photoCount}). You can save it as a draft for now.`
}
