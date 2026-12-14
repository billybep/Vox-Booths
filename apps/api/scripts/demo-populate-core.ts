// Demo data for the development database, created only through the running local API: no SQL, no seed.ts, no env file.
// Pure except for the injected fetch, so the loopback guard and the idempotency can be tested with a mocked fetch.
import { MIN_LISTING_PHOTOS } from '@voxbazaar/shared'
import { deflateSync } from 'node:zlib'
import { SetupCheckError } from './supabase-env'

const fail = (check: string): never => { throw new SetupCheckError(check) }

// ---------- 1. The API must be the local one ----------
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** Returns the normalized base URL, or refuses anything that is not the local API over http on loopback. */
export function assertLocalApi(raw: string): string {
  let url: URL
  try { url = new URL(raw) } catch { return fail('api-base-url') }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname.toLowerCase()) || url.search || url.hash || url.username || url.password)
    return fail('api-base-url')
  if (url.pathname !== '/' && url.pathname !== '') return fail('api-base-url')
  return url.origin
}

// ---------- 2. A small API client over the documented envelope ----------
export type FetchLike = (input: string, init?: any) => Promise<{ status: number; json(): Promise<any> }>
export interface Session { accessToken: string; staffToken?: string }

export class ApiClient {
  constructor(private readonly baseUrl: string, private readonly fetchImpl: FetchLike) {}
  /** Resolves with the envelope's data, or throws SetupCheckError('<label>-<http status>-<error code>'). */
  async call(label: string, method: string, path: string, options: { body?: unknown; session?: Session; form?: unknown } = {}) {
    const headers: Record<string, string> = {}
    if (options.session?.accessToken) headers.authorization = 'Bearer ' + options.session.accessToken
    if (options.session?.staffToken) headers['x-staff-token'] = options.session.staffToken
    let body: unknown
    if (options.form !== undefined) body = options.form
    else if (options.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(options.body) }
    const response = await this.fetchImpl(this.baseUrl + path, { method, headers, body })
    const payload = await response.json().catch(() => null)
    if (response.status >= 400) fail(label + '-' + response.status + '-' + (payload?.error?.code || 'unknown'))
    return payload?.data
  }
}

// ---------- 3. The demo content ----------
export const DEMO_CATEGORIES = [
  { slug: 'home-living', name: 'Home & Living' },
  { slug: 'kitchen-dining', name: 'Kitchen & Dining' },
  { slug: 'jewelry-accessories', name: 'Jewelry & Accessories' },
  { slug: 'art-decor', name: 'Art & Decor' },
]
export const DEMO_SELLER_EMAIL = 'demo-seller@example.com'
export const DEMO_BUYER_EMAIL = 'demo-buyer@example.com'
export const DEMO_SHOP = { shopName: 'Hollow Creek Studio', fullName: 'Dana Reyes', category: 'kitchen-dining', city: 'Asheville', state: 'NC' }
export const DEMO_PRODUCTS = [
  { title: 'Hand-Thrown Stoneware Mug', category: 'kitchen-dining', priceCents: 4200, stock: 14, materials: 'Stoneware clay, food-safe satin glaze', weightOz: 18,
    description: 'Wheel-thrown in small batches and glazed in a soft oatmeal satin. Holds 12 oz, with a handle sized for a full grip. Dishwasher and microwave safe.' },
  { title: 'Black Walnut Serving Board', category: 'kitchen-dining', priceCents: 7800, stock: 6, materials: 'Black walnut, food-grade beeswax finish', weightOz: 40,
    description: 'Cut from a single walnut plank, hand-planed and finished with beeswax and mineral oil. 16 by 9 inches, with a juice groove along one edge.' },
  { title: 'Washed Linen Throw Pillow', category: 'home-living', priceCents: 5400, stock: 11, materials: 'Stonewashed European linen, hidden zipper', weightOz: 14,
    description: 'An 18-inch cover in stonewashed linen that softens with every wash. Hidden zipper, French seams, insert not included.' },
  { title: 'Beeswax Pillar Candle, Set of Three', category: 'home-living', priceCents: 2600, stock: 20, materials: '100% beeswax, cotton wick', weightOz: 22,
    description: 'Poured from unfiltered beeswax with a natural honey scent. Three pillars, four inches each, around 15 hours of burn time per candle.' },
  { title: 'Hammered Sterling Hoop Earrings', category: 'jewelry-accessories', priceCents: 6800, stock: 9, materials: 'Recycled sterling silver', weightOz: 1,
    description: 'Formed from recycled sterling wire, hammered for a faceted shine and tumbled smooth. One-inch hoops on sterling ear wires.' },
  { title: 'Botanical Linocut Print', category: 'art-decor', priceCents: 3900, stock: 8, materials: 'Hand-pulled linocut on cotton rag paper', weightOz: 4,
    description: 'Carved by hand and pulled one sheet at a time in deep forest ink on heavy cotton rag. 8 by 10 inches, signed, unframed.' },
]

// ---------- 4. A placeholder photo, because a listing needs at least one ----------
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf: Uint8Array) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Uint8Array) => {
  const name = new TextEncoder().encode(type), body = new Uint8Array(name.length + data.length)
  body.set(name); body.set(data, name.length)
  const out = new Uint8Array(body.length + 8), view = new DataView(out.buffer)
  view.setUint32(0, data.length); out.set(body, 4); view.setUint32(out.length - 4, crc32(body))
  return out
}
/** A valid solid-colour PNG, so /api/media accepts it and the listing has a photo. The bytes are generated, not fetched. */
export function placeholderPng(rgb: [number, number, number], size = 600): Uint8Array {
  const header = new Uint8Array(13), view = new DataView(header.buffer)
  view.setUint32(0, size); view.setUint32(4, size); header.set([8, 2, 0, 0, 0], 8)
  const row = 1 + size * 3, raw = new Uint8Array(row * size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.set(rgb, y * row + 1 + x * 3)
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', new Uint8Array(0))]
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0; for (const p of parts) { png.set(p, at); at += p.length }
  return png
}
const SWATCHES: [number, number, number][] = [[198, 176, 148], [142, 122, 96], [206, 198, 184], [224, 206, 168], [186, 190, 196], [112, 128, 112]]

// ---------- 5. The run ----------
export interface DemoCounts {
  categoriesCreated: number; categoriesSkipped: number
  sellerCreated: boolean; shopApproved: boolean
  productsCreated: number; productsSkipped: number; productsUnavailable: boolean
  buyerCreated: boolean
}
export interface DemoOptions {
  client: ApiClient
  admin: Session
  sellerPassword: string
  buyerPassword: string
  /** Asked for only when the demo seller already exists, because its password is not stored anywhere. Empty = skip listings. */
  existingSellerPassword?: () => Promise<string>
  makeFormData?: (png: Uint8Array, name: string) => unknown
}

const sameEmail = (a: unknown, b: string) => String(a || '').trim().toLowerCase() === b

export async function populateDemoData(o: DemoOptions): Promise<DemoCounts> {
  const { client, admin } = o
  const counts: DemoCounts = { categoriesCreated: 0, categoriesSkipped: 0, sellerCreated: false, shopApproved: false, productsCreated: 0, productsSkipped: 0, productsUnavailable: false, buyerCreated: false }

  // Categories, through Marketplace Admin.
  const existingCategories: any[] = (await client.call('categories-list', 'GET', '/api/admin/categories', { session: admin })) || []
  const haveSlugs = new Set(existingCategories.map((c: any) => c.slug))
  for (const category of DEMO_CATEGORIES) {
    if (haveSlugs.has(category.slug)) { counts.categoriesSkipped++; continue }
    await client.call('category-create', 'POST', '/api/admin/categories', { session: admin, body: category })
    counts.categoriesCreated++
  }

  // The seller account and its Open Your Shop application. City and state only: no street address anywhere.
  const users: any[] = (await client.call('users-list', 'GET', '/api/admin/users?q=' + encodeURIComponent(DEMO_SELLER_EMAIL), { session: admin })) || []
  let seller: Session | null = null
  if (!users.some((u: any) => sameEmail(u.email, DEMO_SELLER_EMAIL))) {
    const created = await client.call('seller-application', 'POST', '/api/seller/applications', {
      body: { ...DEMO_SHOP, email: DEMO_SELLER_EMAIL, password: o.sellerPassword, client: 'mobile' },
    })
    seller = { accessToken: created.accessToken }
    counts.sellerCreated = true
  } else if (o.existingSellerPassword) {
    const password = (await o.existingSellerPassword()).trim()
    if (password) {
      const session = await client.call('seller-login', 'POST', '/api/auth/login', { body: { email: DEMO_SELLER_EMAIL, password, client: 'mobile' } })
      seller = { accessToken: session.accessToken }
    }
  }

  // Approve the shop so its listings are visible in Shop All.
  const shops: any[] = (await client.call('sellers-list', 'GET', '/api/admin/sellers?q=' + encodeURIComponent(DEMO_SELLER_EMAIL), { session: admin })) || []
  const shop = shops.find((s: any) => sameEmail(s.owner?.email, DEMO_SELLER_EMAIL))
  if (shop && shop.status !== 'approved') {
    await client.call('shop-approve', 'PATCH', '/api/admin/sellers/' + shop.id, { session: admin, body: { status: 'approved' } })
    counts.shopApproved = true
  }

  // Listings, as the seller.
  if (!seller) counts.productsUnavailable = true
  else {
    const mine: any[] = (await client.call('products-list', 'GET', '/api/seller/products', { session: seller })) || []
    const haveTitles = new Set(mine.map((p: any) => String(p.title || '').trim().toLowerCase()))
    for (const [i, product] of DEMO_PRODUCTS.entries()) {
      if (haveTitles.has(product.title.toLowerCase())) { counts.productsSkipped++; continue }
      let images: string[] = []
      if (o.makeFormData) {
        // Three photos: publishing a listing needs MIN_LISTING_PHOTOS (lib/listing-rules.ts).
        for (let k = 0; k < MIN_LISTING_PHOTOS; k++) {
          const form = o.makeFormData(placeholderPng(SWATCHES[(i + k) % SWATCHES.length]), `demo-${i + 1}-${k + 1}.png`)
          const uploaded = await client.call('media-upload', 'POST', '/api/media', { session: seller, form })
          images.push(uploaded.url)
        }
      }
      await client.call('product-create', 'POST', '/api/seller/products', { session: seller, body: { ...product, images, status: 'published' } })
      counts.productsCreated++
    }
  }

  // The buyer account, through the normal sign-up route.
  const buyers: any[] = (await client.call('buyers-list', 'GET', '/api/admin/users?q=' + encodeURIComponent(DEMO_BUYER_EMAIL), { session: admin })) || []
  if (!buyers.some((u: any) => sameEmail(u.email, DEMO_BUYER_EMAIL))) {
    await client.call('buyer-register', 'POST', '/api/auth/register', {
      body: { fullName: 'Demo Buyer', email: DEMO_BUYER_EMAIL, password: o.buyerPassword, client: 'mobile' },
    })
    counts.buyerCreated = true
  }
  return counts
}
