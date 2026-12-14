// Review photos (Product Audit WP8, migration 0019). A buyer uploads up to 3 photos of an item they received, then sends
// their URLs with the review. Each photo is stored under a name tied to the vendor order (reviews/<vendorOrderId>/…), so the
// review route can check that every URL is this order's own upload: no other buyer's photo, listing photo or outside link.
import { isAllowedMediaUrl, type MediaUrlRules } from './media-check'
import { isSafeMediaName } from './media-path'

export const MAX_REVIEW_PHOTOS = 3
export const REVIEW_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

/** Storage key for a new review photo of this vendor order (the server picks the file name). */
export const reviewPhotoKey = (vendorOrderId: string, fileId: string, ext: string) => `reviews/${vendorOrderId}/${fileId}.${ext}`

/** True when the URL is one of our stored uploads made for this vendor order through POST /api/reviews/photos. */
export function isReviewPhotoFor(url: unknown, vendorOrderId: string, rules: MediaUrlRules): boolean {
  if (typeof url !== 'string' || !isSafeMediaName(vendorOrderId) || !isAllowedMediaUrl(url, rules)) return false
  let path: string
  try { path = new URL(url).pathname } catch { return false }
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (!isSafeMediaName(name)) return false
  // Local storage flattens the key (reviews_<vo>_<file>); S3/R2 keeps it (…/reviews/<vo>/<file>).
  return name.startsWith(`reviews_${vendorOrderId}_`) || path.endsWith(`/reviews/${vendorOrderId}/${name}`)
}

/** Validates the optional `photos` of a new review. Missing means none. Duplicates are refused, order is kept. */
export function parseReviewPhotos(value: unknown, vendorOrderId: string, rules: MediaUrlRules): { photos: string[]; details: { field: string; message: string }[] } {
  if (value === undefined || value === null) return { photos: [], details: [] }
  if (!Array.isArray(value)) return { photos: [], details: [{ field: 'photos', message: 'Photos must be a list' }] }
  if (value.length > MAX_REVIEW_PHOTOS) return { photos: [], details: [{ field: 'photos', message: `Add at most ${MAX_REVIEW_PHOTOS} photos` }] }
  if (new Set(value).size !== value.length) return { photos: [], details: [{ field: 'photos', message: 'Each photo can be added once' }] }
  if (!value.every((u) => isReviewPhotoFor(u, vendorOrderId, rules))) return { photos: [], details: [{ field: 'photos', message: 'Upload photos with the review form' }] }
  return { photos: value as string[], details: [] }
}

/** The stored photos of a review row: [] for rows written before 0019 or by an API without it. */
export const reviewPhotos = (row: any): string[] => (Array.isArray(row?.photos) ? row.photos.filter((x: unknown) => typeof x === 'string') : [])
