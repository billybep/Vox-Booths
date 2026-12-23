// @voxbazaar/shared — constants, types, permissions and formatting used by
// apps/api, apps/web and apps/mobile. Keep this package dependency-free.
export { checkoutState } from './checkout'
export * from './site-images'

export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'Washington, DC', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
}

export type Role = 'buyer' | 'seller' | 'admin'
export type StaffRole = 'super_admin' | 'support' | 'moderator'

/** Admin permissions. The API enforces these; apps use them only to hide menus. */
export const PERMISSIONS = {
  'stats:read': ['super_admin', 'support', 'moderator'],
  'sellers:read': ['super_admin', 'moderator', 'support'],
  'sellers:review': ['super_admin', 'moderator'],
  'products:moderate': ['super_admin', 'moderator'],
  'reports:manage': ['super_admin', 'moderator'],
  'orders:read': ['super_admin', 'support'],
  'orders:refund': ['super_admin', 'support'],
  'users:manage': ['super_admin', 'support'],
  'staff:manage': ['super_admin'],
  'categories:manage': ['super_admin'],
  'finance:read': ['super_admin'],
  'settings:manage': ['super_admin'],
  'audit:read': ['super_admin'],
} as const satisfies Record<string, readonly StaffRole[]>

export type Permission = keyof typeof PERMISSIONS
export const can = (user: { role?: string; staffRole?: string | null } | null | undefined, permission: Permission): boolean =>
  !!user && user.role === 'admin' && !!user.staffRole && (PERMISSIONS[permission] as readonly string[]).includes(user.staffRole)

export const STAFF_ROLE_LABEL: Record<StaffRole, string> = { super_admin: 'Super Admin', support: 'Support', moderator: 'Moderator' }

export const VENDOR_ORDER_FLOW: Record<string, string[]> = {
  awaiting_shipment: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  preparing_pickup: ['ready_for_pickup', 'cancelled'],
  ready_for_pickup: ['picked_up'],
}
export const OPEN_VENDOR_STATUSES = ['awaiting_shipment', 'preparing_pickup', 'ready_for_pickup']
export const COMPLETED_VENDOR_STATUSES = ['delivered', 'picked_up']

export const STATUS_LABEL: Record<string, string> = {
  awaiting_shipment: 'Awaiting shipment', shipped: 'Shipped', delivered: 'Delivered', preparing_pickup: 'Preparing for pickup',
  ready_for_pickup: 'Ready for pickup', picked_up: 'Picked up', cancelled: 'Cancelled', refunded: 'Refunded', partially_refunded: 'Partially refunded',
  pending: 'Pending review', approved: 'Approved', rejected: 'Rejected', suspended: 'Suspended', published: 'Published', draft: 'Draft',
  removed: 'Removed', not_started: 'Not started', submitted: 'Submitted', verified: 'Verified', not_connected: 'Not connected',
  onboarding: 'Onboarding', active: 'Active', disabled: 'Disabled', open: 'Open', resolved: 'Resolved', dismissed: 'Dismissed',
  paid: 'Paid', requires_payment: 'Awaiting payment', failed: 'Payment failed',
}
export const statusLabel = (s?: string | null) => (s ? STATUS_LABEL[s] || s : '')

export const formatCents = (cents: number | null | undefined) =>
  cents == null ? '' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
export const dollarsToCents = (v: string | number) => Math.round(Number(String(v).replace(/[$,\s]/g, '')) * 100)
export const centsToDollars = (c: number) => (c / 100).toFixed(2)

export const slugify = (s: string) =>
  String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

export const isEmail = (s: unknown) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim())
export const isZip = (s: unknown) => /^\d{5}(-\d{4})?$/.test(String(s || '').trim())
export const isStrongPassword = (s: unknown) => /^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(String(s || ''))

export const RESERVED_SLUGS = ['admin', 'login', 'register', 'account', 'products', 'product', 'shop', 'api', 'checkout', 'cart', 'help', 'studio', 'sell', 'makers', 'local', 'orders', 'search']

/** A listing needs this many photos to be published (Product Audit WP4 photo rules). Drafts may have fewer. */
export const MIN_LISTING_PHOTOS = 3

export const PRODUCT_TAGS = ['personalized', 'made-to-order', 'free-shipping', 'pickup', 'on-sale', 'vintage', 'in-stock'] as const

/** Business-day date math used for “Estimated arrival” labels. */
export function addBusinessDays(date: Date, days: number) {
  const d = new Date(date)
  let left = days
  while (left > 0) { d.setDate(d.getDate() + 1); const w = d.getDay(); if (w !== 0 && w !== 6) left-- }
  return d
}
export const processingLabel = (range?: number[] | null) => (range ? (range[0] === range[1] ? `${range[0]} business days` : `${range[0]}–${range[1]} business days`) : '')
export function arrivalWindow(processing: number[], transit: number[] = [2, 5], from = new Date()) {
  const f = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${f(addBusinessDays(from, processing[0] + transit[0]))}–${f(addBusinessDays(from, processing[1] + transit[1]))}`
}

// ---------- Core entity types (API response shapes) ----------
export interface User { id: string; email: string; fullName: string; role: Role; staffRole: StaffRole | null; shopId: string | null; status: 'active' | 'disabled' }
export interface ShippingProfile { flatRateCents: number; freeOverCents: number | null; pickup: boolean; processingDays: [number, number] }
export interface VariantOption { label: string; priceCents?: number; stock?: number | null }
export interface Variants { name: string; options: VariantOption[] }
export interface Personalization { label: string; maxLength: number; required: boolean }
export interface ShopSummary { id: string; slug: string; name: string; city: string; state: string; logo: string; brandColor: string; founding: boolean; verified: boolean; pickup: boolean; ratingAvg: number | null; ratingCount: number }
export interface Product {
  id: string; slug: string; shopId: string; title: string; category: string; description: string; materials: string
  priceCents: number; salePriceCents: number | null; stock: number | null; tags: string[]; images: string[]; videoUrl: string
  variants: Variants | null; personalization: Personalization | null; processingDays: [number, number] | null
  weightOz: number | null; dimensions: string; status: 'published' | 'draft' | 'removed'; ratingAvg: number | null; ratingCount: number
  fromPriceCents?: number; hasPriceRange?: boolean; freeShipping?: boolean; shop?: ShopSummary; createdAt: string
}
export interface Review { id: string; productId: string; productTitle?: string; shopId: string; authorName: string; rating: number; body: string; reply: string | null; createdAt: string }

export const formatDate = (iso?: string | Date | null, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) =>
  iso ? new Date(iso).toLocaleDateString('en-US', opts) : ''

/**
 * The meta line under a maker's name on a booth card: category, item count, local pickup.
 *
 * Each part is omitted when it has nothing to say, so the line never shows a dangling separator or the word
 * `undefined`. The count in particular is only printed when the API sent one and it is above zero: /api/home used to
 * omit `productCount` entirely, which rendered as "Kitchen & dining · items".
 */
/** `labels` lets a translated page supply its own item count and pickup words; English is the default. */
export const shopMetaLine = (shop: { category?: string | null; productCount?: number | null; shipping?: { pickup?: boolean } | null }, labels?: { items: (count: number) => string; pickup: string }) => {
  const count = Number(shop?.productCount)
  return [
    // A booth category may be free text or a slug; categoryLabel handles both and never renders a slug.
    categoryLabel(shop?.category),
    Number.isFinite(count) && count > 0 ? (labels ? labels.items(count) : `${count} ${count === 1 ? 'item' : 'items'}`) : '',
    shop?.shipping?.pickup ? (labels ? labels.pickup : 'Local pickup') : '',
  ].filter(Boolean).join(' · ')
}

/**
 * The marketplace's categories, as seeded. Marketplace Admin can rename or add categories, so this list is the
 * fallback for a label, not the authority: pass the API's own list to categoryLabel when a screen has loaded it.
 */
export const CATEGORIES: { slug: string; name: string }[] = [
  { slug: 'home-living', name: 'Home & Living' },
  { slug: 'kitchen-dining', name: 'Kitchen & Dining' },
  { slug: 'jewelry-accessories', name: 'Jewelry & Accessories' },
  { slug: 'art-decor', name: 'Art & Decor' },
]

/** 'bath-and-body' → 'Bath And Body'. Only used when no name is known, so a slug never reaches the screen. */
const titleCaseSlug = (slug: string) =>
  slug.split('-').filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')

/**
 * The display name for a category. A name from `fromApi` wins (Marketplace Admin may have renamed it), then the
 * canonical list, then the title-cased slug. Free text a seller typed (shops.category, e.g. "Leather goods") is
 * returned unchanged, because it is already a label and not a slug.
 */
export const categoryLabel = (value?: string | null, fromApi?: { slug: string; name: string }[] | null) => {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const named = fromApi?.find((c) => c.slug === raw)?.name ?? CATEGORIES.find((c) => c.slug === raw)?.name
  if (named) return named
  // Anything that is not slug-shaped is already a human label; leave it as the seller wrote it.
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(raw) ? titleCaseSlug(raw) : raw
}

/** One wording for the city rule, so both API routes and both forms say exactly the same thing. */
export const CITY_NOT_STATE_MESSAGE = 'Enter your city, not a state'

/**
 * State names that are also the names of real US cities or towns, so a seller may legitimately type one in City:
 * New York NY, Washington NC, Wyoming MI, Indiana PA, Delaware OH, Nevada MO, Virginia MN, Kansas OK, Ohio IL,
 * Michigan ND, Iowa LA, Oregon WI, Maine NY and Utah TX all exist.
 */
export const STATE_NAMES_THAT_ARE_CITIES = [
  'New York', 'Washington', 'Wyoming', 'Indiana', 'Delaware', 'Nevada', 'Virginia',
  'Kansas', 'Ohio', 'Michigan', 'Iowa', 'Oregon', 'Maine', 'Utah',
]
const ALLOWED_CITY_NAMES = new Set(STATE_NAMES_THAT_ARE_CITIES.map((n) => n.toLowerCase()))

/**
 * True when a City field holds a state instead of a city, ignoring case and repeated spaces.
 *
 * Two kinds are refused:
 *  * a two-letter state code — "TX", "LA", "NY" — which is an abbreviation and never a city name;
 *  * a full state name that is not also a real city, such as "Texas" or "California".
 *
 * A full state name that *is* a real city is accepted (STATE_NAMES_THAT_ARE_CITIES): people genuinely live in New
 * York and in Washington. "Washington, DC" stays refused, because that is the state entry's own wording rather
 * than the city's.
 *
 * The comparison is on the whole field, so names that merely contain a state name — "New York City",
 * "Kansas City", "Washington Heights" — were never affected either way.
 */
export const cityLooksLikeState = (city?: string | null) => {
  const value = String(city ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  if (!value) return false
  // A real city that happens to share a state's name wins over the state-name check, but never over the code
  // check: no entry here is two letters, so an abbreviation can still not slip through.
  if (ALLOWED_CITY_NAMES.has(value)) return false
  return Object.entries(US_STATES).some(([code, name]) => value === code.toLowerCase() || value === name.toLowerCase())
}

// ---- Seller plans (brief §3; apps/api/src/lib/subscriptions.ts). Prices are integer cents; the API checks Stripe's Price. ----
export const SELLER_PLANS = {
  starter: { name: 'Starter Booth', priceCents: 0, interval: null },
  premium: { name: 'Premium Booth', priceCents: 1999, interval: 'month' },
} as const
export type SellerPlan = keyof typeof SELLER_PLANS
/** Stripe statuses that keep Premium on (past_due is Stripe's retry window). */
export const PREMIUM_ACTIVE_STATUSES = ['trialing', 'active', 'past_due'] as const
