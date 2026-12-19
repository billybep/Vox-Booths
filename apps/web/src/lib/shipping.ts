// What shipping costs, in one line, for display next to a product's price.
//
// This only formats integer cents the API already sent (`shop.shipping.flatRateCents`, `freeOverCents`) and the
// listing's own `freeShipping` flag. It never works out an amount: shipping, fees and tax are decided on the
// backend, and the real total a buyer pays comes from the checkout quote.
import { formatCents } from './format'
import { translate } from '../i18n/translate'
import type { Locale } from '../i18n/config'

interface ShippingProduct { freeShipping?: boolean }
interface ShippingShop { shipping?: { flatRateCents?: number | null; freeOverCents?: number | null; pickup?: boolean } | null }

/**
 * '+ $4.50 shipping', '+ $4.50 shipping · free over $50.00', 'Free shipping', or '' when the API has not said.
 * An empty string is deliberate: saying nothing is better than implying free shipping.
 */
export function shippingNote(product: ShippingProduct, shop: ShippingShop, locale: Locale = 'en'): string {
  const shipping = shop?.shipping
  const flat = shipping?.flatRateCents
  if (flat == null || !Number.isFinite(Number(flat))) return ''

  const free = product?.freeShipping === true || Number(flat) === 0
  const freeOver = shipping?.freeOverCents
  const parts = [
    free ? translate(locale, 'ship.free') : translate(locale, 'ship.plus', { price: formatCents(Number(flat)) }),
    // A threshold only means something while the buyer is still paying for shipping.
    !free && freeOver != null && Number.isFinite(Number(freeOver)) ? translate(locale, 'ship.freeOver', { price: formatCents(Number(freeOver)) }) : '',
    shipping?.pickup ? translate(locale, 'ship.pickup') : '',
  ]
  return parts.filter(Boolean).join(' · ')
}
