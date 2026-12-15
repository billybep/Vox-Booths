'use client'
import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, ArrowRight, MapPin, Minus, Plus, ShoppingBag, Trash2, Truck } from 'lucide-react'
import { api } from '../api'
import { Media } from '../components/Cards'
import { PageIntro } from '../components/Layout'
import { EMPTY_CTA, EmptyState, ErrorState, LoadingBlock } from '../components/ui'
import { useCart } from '../state/cart'
import { formatCents, processingLabel } from '../lib/format'
import { href } from '../lib/router'

const keyOf = (l: any) => [l.productId, l.variant || '', (l.personalization || '').trim()].join('|')

type Destination = { state?: string; zip?: string; line1?: string; line2?: string; city?: string }
/**
 * Live quote for the current bag. Re-requested whenever items, delivery, destination or the chosen carrier rates
 * change. A full street address can bring live carrier rates per shop (shippingOptions); typing in it waits a moment
 * so each keystroke does not ask for rates. `refresh` asks again after a chosen rate expired.
 */
export function useQuote(destination: Destination = {}, shipping: Record<string, string> = {}, refresh = 0) {
  const cart = useCart()
  const [state, setState] = useState<{ quote: any; error: any; loading: boolean }>({ quote: null, error: null, loading: true })
  const choice = Object.fromEntries(Object.entries(shipping).filter(([, q]) => q).map(([k, q]) => [k, { quoteId: q }]))
  const street = destination.line1 ? { line1: destination.line1, line2: destination.line2 || '', city: destination.city || '' } : {}
  const body = useMemo(() => JSON.stringify({ items: cart.payload, delivery: cart.delivery, destination: { state: destination.state, zip: destination.zip, ...street }, ...(Object.keys(choice).length ? { shipping: choice } : {}) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cart.payload, cart.delivery, destination.state, destination.zip, destination.line1, destination.line2, destination.city, JSON.stringify(choice)])
  useEffect(() => {
    let alive = true
    if (!cart.ready) return
    if (!cart.items.length) { setState({ quote: null, error: null, loading: false }); return }
    setState((s) => ({ ...s, loading: true }))
    const run = () => api.checkout.quote(JSON.parse(body)).then((quote: any) => alive && setState({ quote, error: null, loading: false })).catch((error: any) => alive && setState({ quote: null, error, loading: false }))
    const timer = destination.line1 ? setTimeout(run, 600) : (run(), null)
    return () => { alive = false; if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body, cart.ready, refresh])
  return state
}

/** Shown by the bag and by checkout when there is nothing in the bag. */
export function EmptyBag() {
  return <EmptyState icon={ShoppingBag} title="Your bag is empty" body="Discover handmade goods from independent makers." cta={EMPTY_CTA.shopAll} />
}

export function CartPage() {
  const cart = useCart()
  const { quote, error, loading } = useQuote()
  if (!cart.ready) return <div className="vb-container vb-page min-h-screen"><LoadingBlock label="Loading your bag…" /></div>
  if (!cart.items.length) return <div className="vb-container vb-page vb-commerce-page"><PageIntro title="Your bag" />
    <EmptyBag /></div>
  if (loading && !quote) return <div className="vb-container vb-page min-h-screen"><LoadingBlock label="Updating your bag…" /></div>
  if (error) return <div className="vb-container vb-page"><ErrorState error={error} onRetry={() => location.reload()} /></div>

  const problems: Record<string, string> = Object.fromEntries((quote?.errors || []).map((e: any) => [e.productId, e.message]))
  const shopCount = quote.shops.length
  return <div className="vb-container vb-page vb-commerce-page">
    <PageIntro title="Your bag" description={shopCount > 1 ? `You’re buying from ${shopCount} independent makers. You’ll check out once, and each maker ships their part of your order.` : 'Your order ships directly from the maker.'} />
    {quote.errors.length > 0 && <div className="vb-form-error" role="alert"><AlertCircle size={17} /> Some items need your attention before checkout.</div>}
    <div className="vb-commerce-columns">
      <div className="vb-bag-groups">
        {quote.shops.map((g: any, gi: number) => <section className="vb-commerce-card vb-bag-group" key={g.shopId}>
          <header className="vb-bag-shop"><a href={href('/shop/' + g.shop.slug)}><b>{g.shop.name}</b></a><span><MapPin size={13} /> {g.shop.city}, {g.shop.state} · Ready in {processingLabel(g.processingDays)}</span></header>
          {g.items.map((l: any, li: number) => { const k = keyOf(l); return <div className="vb-commerce-cart-row" key={k}>
            <Media src={l.image} alt="" eager={gi === 0 && li < 3} />
            <div>
              <a href={href('/product/' + l.slug)}><strong>{l.title}</strong></a>
              <p>{[l.variant && `${l.variantName}: ${l.variant}`, l.personalization && `Personalization: “${l.personalization}”`, `${formatCents(l.unitCents)} each`].filter(Boolean).join(' · ')}</p>
              <div className="vb-bag-actions">
                <div className="vb-commerce-quantity"><button onClick={() => cart.setQuantity(k, l.quantity - 1)} aria-label={`Decrease ${l.title}`}><Minus size={14} /></button><span>{l.quantity}</span><button onClick={() => cart.setQuantity(k, l.quantity + 1)} aria-label={`Increase ${l.title}`}><Plus size={14} /></button></div>
                <button className="vb-commerce-textbtn" onClick={() => cart.remove(k)}><Trash2 size={14} /> Remove</button>
              </div>
            </div>
            <b>{formatCents(l.lineCents)}</b>
          </div> })}
          <div className="vb-delivery-choice" role="radiogroup" aria-label={`Delivery from ${g.shop.name}`}>
            <label className={g.delivery === 'ship' ? 'chosen' : ''}><input type="radio" name={'d-' + g.shopId} checked={g.delivery === 'ship'} onChange={() => cart.setDelivery(g.shopId, 'ship')} /><Truck size={17} /><span>Ship to me<small>{g.shippingCents === 0 && g.delivery === 'ship' ? 'Free' : formatCents(g.flatRateCents)}{g.freeOverCents != null && g.subtotalCents < g.freeOverCents ? ` · free over ${formatCents(g.freeOverCents)}` : ''}</small></span></label>
            {g.pickupAvailable && <label className={g.delivery === 'pickup' ? 'chosen' : ''}><input type="radio" name={'d-' + g.shopId} checked={g.delivery === 'pickup'} onChange={() => cart.setDelivery(g.shopId, 'pickup')} /><MapPin size={17} /><span>Local pickup in {g.shop.city}<small>Free · the maker will message you a pickup time</small></span></label>}
          </div>
          <div className="vb-commerce-summary-line vb-bag-subtotal"><span>Booth subtotal</span><b>{formatCents(g.subtotalCents + g.shippingCents)}</b></div>
        </section>)}
        {cart.items.filter((l) => problems[l.productId] && !quote.shops.some((g: any) => g.items.some((x: any) => keyOf(x) === l.key))).map((l) =>
          <div className="vb-commerce-card vb-bag-problem" key={l.key}><AlertCircle size={18} /><span>{problems[l.productId]}</span><button className="vb-commerce-textbtn" onClick={() => cart.remove(l.key)}><Trash2 size={14} /> Remove</button></div>)}
      </div>
      <aside>
        <div className="vb-commerce-summary">
          <h3>Order summary</h3>
          <div className="vb-commerce-summary-line"><span>Items</span><b>{formatCents(quote.itemsCents)}</b></div>
          <div className="vb-commerce-summary-line"><span>Shipping ({shopCount} {shopCount === 1 ? 'shop' : 'shops'})</span><b>{quote.shippingCents ? formatCents(quote.shippingCents) : 'Free'}</b></div>
          <div className="vb-commerce-summary-line"><span>Sales tax</span><b>Calculated at checkout</b></div>
          <div className="vb-commerce-total"><span>Subtotal</span><strong>{formatCents(quote.itemsCents + quote.shippingCents)}</strong></div>
        </div>
        <a className={'vb-button vb-commerce-full' + (quote.errors.length ? ' is-disabled' : '')} aria-disabled={quote.errors.length > 0} href={quote.errors.length ? undefined : href('/checkout')}>Checkout <ArrowRight size={18} /></a>
        <a className="vb-commerce-back" href={href('/products')}>Continue shopping</a>
      </aside>
    </div>
  </div>
}
