// Site image slots: the fixed places on the public website whose photo Marketplace Admin can replace
// (Marketplace Admin › Site images), e.g. to swap the temporary AI-generated hero and sell band photos for real ones.
// The API stores only the slots that were replaced, in the `settings` row `siteImages`; a slot with no stored image shows the built-in default below, so the site never shows a gap.
// To add a slot: add it here, then read it in the page with `siteImage(images, key)`. No database change is needed.

export type SiteImageVariant = { url: string; width: number }
/** What the API stores for a replaced slot. `variants` are smaller copies for `srcSet` (largest first is not required). */
export type SiteImage = { url: string; width: number; height: number; alt: string; variants: SiteImageVariant[]; updatedAt: string }

export type SiteImageSlot = {
  key: string
  /** Where it appears, as an admin would describe it. */
  section: string
  label: string
  description: string
  /** Frame the photo is cropped into, as width / height. The admin preview uses the same frame. */
  aspect: number
  aspectLabel: string
  /** Smallest width that still looks sharp in the largest frame; smaller uploads are refused. */
  minWidth: number
  /** Smaller copies the browser creates for `srcSet` (only those narrower than the upload). */
  variantWidths: number[]
  /** Shown when nothing was uploaded. `src: null` keeps the site's neutral placeholder. */
  fallback: { src: string | null; srcSet?: string; alt: string }
  /** How the admin preview fits the image into the frame: logos are shown whole (contain), photos fill it (cover). */
  fit?: 'cover' | 'contain'
}

/** The admin uploader resizes images to at most this width; the API refuses wider new images. */
export const SITE_IMAGE_MAX_WIDTH = 2400

export const SITE_IMAGE_SLOTS: readonly SiteImageSlot[] = [
  {
    key: 'site.logo', section: 'Brand', label: 'Site logo',
    description: 'The VoxBooths logo at the top and bottom of every store page. Use a wide logo on a transparent or white background (PNG or WebP keeps transparency). Marketplace Admin and My Shop Dashboard keep the “V” mark.',
    aspect: 4 / 1, aspectLabel: 'about 4:1', minWidth: 600, variantWidths: [], fit: 'contain',
    fallback: { src: '/images/voxbooths-logo-header.png', alt: 'VoxBooths by Voxlumedia' },
  },
  {
    key: 'home.hero', section: 'Home page', label: 'Next Bazaar Day hero photo 1',
    description: 'The first full-width photo behind the Next Bazaar Day hero at the top of the home page (the hero changes to photo 2 every few seconds). It fades into cream on the left (on phones it sits on top of the text), so keep the subject in the right ~60%. Use a real maker or market photo, not a stock photo.',
    aspect: 16 / 9, aspectLabel: '16:9', minWidth: 1600, variantWidths: [800, 1200],
    fallback: { src: '/images/hero/winter-makers-bazaar.webp', alt: 'A lantern-lit indoor winter makers market: booths of spices, textiles, ceramics and prints under a glass roof, with shoppers browsing' },
  },
  {
    key: 'home.hero2', section: 'Home page', label: 'Next Bazaar Day hero photo 2',
    description: 'The second hero photo: it fades in after photo 1 every few seconds, and shoppers can also switch with the arrows or a swipe. Same frame as photo 1: it fades into cream on the left (on phones it sits on top of the text), so keep the subject in the right ~60%.',
    aspect: 16 / 9, aspectLabel: '16:9', minWidth: 1600, variantWidths: [800, 1200],
    fallback: { src: '/images/hero/handmade-local-market.webp', alt: 'Shoppers walking between maker booths under a “Handmade & Local” sign in a sunlit market hall' },
  },
  {
    key: 'home.catPersonalized', section: 'Home page', label: 'Personalized Gifts category photo',
    description: 'The round photo for Personalized Gifts in the “Shop by category” row on the home page. The other categories take their photo from Marketplace Admin › Categories. Without an upload the row shows the photo of the newest personalizable listing. Keep the subject in the centre: the photo is cropped to a circle.',
    aspect: 1, aspectLabel: '1:1 (cropped to a circle)', minWidth: 400, variantWidths: [], fallback: { src: null, alt: '' },
  },
  {
    key: 'home.sellerInvite', section: 'Home page', label: '“Open your booth. Sell live.” band',
    description: 'The maker-at-work photo in the cream “For makers” band near the bottom of the home page. It fades into the cream on its left edge (top on phones), so keep the subject in the right half. Without an upload the built-in placeholder photo is shown.',
    aspect: 4 / 3, aspectLabel: '4:3', minWidth: 800, variantWidths: [],
    fallback: { src: '/images/placeholders/sell-band-maker.jpg', alt: 'A potter shaping a vase on a wheel in a sunny studio, with a camera on a tripod set up to stream her work' },
  },
]

export const siteImageSlot = (key: string) => SITE_IMAGE_SLOTS.find((s) => s.key === key)

/** The image to show for a slot: the uploaded one, or the built-in default. */
export function siteImage(images: Record<string, SiteImage> | null | undefined, key: string): { src: string | null; srcSet?: string; alt: string; replaced: boolean } {
  const slot = siteImageSlot(key)
  const img = images?.[key]
  if (img?.url) {
    const widths = [...(img.variants || []), { url: img.url, width: img.width }].filter((v) => v.url && v.width > 0)
    return { src: img.url, srcSet: widths.length > 1 ? widths.sort((a, b) => a.width - b.width).map((v) => `${v.url} ${v.width}w`).join(', ') : undefined, alt: img.alt || slot?.fallback.alt || '', replaced: true }
  }
  return { ...(slot?.fallback || { src: null, alt: '' }), replaced: false }
}
