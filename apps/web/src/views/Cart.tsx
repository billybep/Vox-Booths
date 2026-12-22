'use client'
import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, ArrowRight, MapPin, Minus, Plus, ShoppingBag, Trash2, Truck } from 'lucide-react'
import { api } from '../api'
import { Media } from '../components/Cards'
import { PageIntro } from '../components/Layout'
import { EMPTY_CTA, EmptyState, ErrorState, LoadingBlock } from '../components/ui'
import { useCart } from '../state/cart'
import { useSaved } from '../state/saved'
import { RecentlyViewed, SavedShelf, TopRatedShelf } from '../components/RecentlyViewed'
import { formatCents, processingLabel } from '../lib/format'
import { href } from '../lib/router'
import { useIntlLocale, useLocale, useT } from '../i18n'
import { apiText } from '../i18n/apiText'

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

/** Shown by the bag and by checkout when there is nothing in the bag: the empty state, then ideas to fill it (saved
 *  items, recently viewed, top rated). Each shelf hides itself when it has nothing to show. */
export function EmptyBag() {
  const t = useT()
  const saved = useSaved()
  return <>
    <EmptyState icon={ShoppingBag} title={t('cart.empty')} body={t('cart.emptyBody')} cta={EMPTY_CTA.shopAll} />
    {saved.ready && saved.ids.length > 0 && <SavedShelf slugs={saved.ids} className="mt-12" />}
    <RecentlyViewed className="mt-12" />
    <TopRatedShelf className="mt-12" />
  </>
}

export function CartPage() {
  const t = useT(), locale = useIntlLocale(), lang = useLocale()
  const cart = useCart()
  const { quote, error, loading } = useQuote()
  if (!cart.ready) return <div className="vb-container vb-page min-h-screen"><LoadingBlock label={t('cart.loading')} /></div>
  if (!cart.items.length) return <div className="vb-container vb-page vb-commerce-page"><PageIntro title={t('cart.title')} />
    <EmptyBag /></div>
  if (loading && !quote) return <div className="vb-container vb-page min-h-screen"><LoadingBlock label={t('cart.updating')} /></div>
  if (error) return <div className="vb-container vb-page"><ErrorState error={error} onRetry={() => location.reload()} /></div>

  const problems: Record<string, string> = Object.fromEntries((quote?.errors || []).map((e: any) => [e.productId, e.message]))
  const shopCount = quote.shops.length
  return <div className="vb-container vb-page vb-commerce-page">
    <PageIntro title={t('cart.title')} description={shopCount > 1 ? t('cart.many', { count: shopCount }) : t('cart.one')} />
    {quote.errors.length > 0 && <div className="vb-form-error" role="alert"><AlertCircle size={17} /> {t('cart.attention')}</div>}
    <div className="vb-commerce-columns">
      <div className="vb-bag-groups">
        {quote.shops.map((g: any, gi: number) => <section className="vb-commerce-card vb-bag-group" key={g.shopId}>
          <header className="vb-bag-shop"><a href={href('/shop/' + g.shop.slug)}><b><bdi>{g.shop.name}</bdi></b></a><span><MapPin size={13} /> <bdi>{g.shop.city}, {g.shop.state}</bdi> · {t('cart.readyIn', { time: processingLabel(g.processingDays, locale) })}</span></header>
          {g.items.map((l: any, li: number) => { const k = keyOf(l); return <div className="vb-commerce-cart-row" key={k}>
            <Media src={l.image} alt="" eager={gi === 0 && li < 3} />
            <div>
              <a href={href('/product/' + l.slug)}><strong><bdi>{l.title}</bdi></strong></a>
              <p>{[l.variant && `${l.variantName}: ${l.variant}`, l.personalization && t('cart.personalization', { text: l.personalization }), t('cart.each', { price: formatCents(l.unitCents) })].filter(Boolean).map((part, i) => <span key={i}>{i ? ' · ' : ''}<bdi>{part}</bdi></span>)}</p>
              <div className="vb-bag-actions">
                <div className="vb-commerce-quantity"><button onClick={() => cart.setQuantity(k, l.quantity - 1)} aria-label={t('cart.decrease', { title: l.title })}><Minus size={14} /></button><span>{l.quantity}</span><button onClick={() => cart.setQuantity(k, l.quantity + 1)} aria-label={t('cart.increase', { title: l.title })}><Plus size={14} /></button></div>
                <button className="vb-commerce-textbtn" onClick={() => cart.remove(k)}><Trash2 size={14} /> {t('cart.remove')}</button>
              </div>
            </div>
            <b>{formatCents(l.lineCents)}</b>
          </div> })}
          <div className="vb-delivery-choice" role="radiogroup" aria-label={t('cart.deliveryFrom', { name: g.shop.name })}>
            <label className={g.delivery === 'ship' ? 'chosen' : ''}><input type="radio" name={'d-' + g.shopId} checked={g.delivery === 'ship'} onChange={() => cart.setDelivery(g.shopId, 'ship')} /><Truck size={17} /><span>{t('cart.shipToMe')}<small>{g.shippingCents === 0 && g.delivery === 'ship' ? t('cart.free') : formatCents(g.flatRateCents)}{g.freeOverCents != null && g.subtotalCents < g.freeOverCents ? t('cart.freeOver', { price: formatCents(g.freeOverCents) }) : ''}</small></span></label>
            {g.pickupAvailable && <label className={g.delivery === 'pickup' ? 'chosen' : ''}><input type="radio" name={'d-' + g.shopId} checked={g.delivery === 'pickup'} onChange={() => cart.setDelivery(g.shopId, 'pickup')} /><MapPin size={17} /><span>{t('cart.pickupIn', { city: g.shop.city })}<small>{t('cart.pickupNote')}</small></span></label>}
          </div>
          <div className="vb-commerce-summary-line vb-bag-subtotal"><span>{t('cart.boothSubtotal')}</span><b>{formatCents(g.subtotalCents + g.shippingCents)}</b></div>
        </section>)}
        {cart.items.filter((l) => problems[l.productId] && !quote.shops.some((g: any) => g.items.some((x: any) => keyOf(x) === l.key))).map((l) =>
          <div className="vb-commerce-card vb-bag-problem" key={l.key}><AlertCircle size={18} /><span>{apiText(lang, problems[l.productId])}</span><button className="vb-commerce-textbtn" onClick={() => cart.remove(l.key)}><Trash2 size={14} /> {t('cart.remove')}</button></div>)}
      </div>
      <aside>
        <div className="vb-commerce-summary">
          <h3>{t('cart.summary')}</h3>
          <div className="vb-commerce-summary-line"><span>{t('cart.items')}</span><b>{formatCents(quote.itemsCents)}</b></div>
          <div className="vb-commerce-summary-line"><span>{t('cart.shippingShops', { shops: t.n('unit.shopsPlain', shopCount) })}</span><b>{quote.shippingCents ? formatCents(quote.shippingCents) : t('cart.free')}</b></div>
          <div className="vb-commerce-summary-line"><span>{t('cart.salesTax')}</span><b>{t('cart.taxLater')}</b></div>
          <div className="vb-commerce-total"><span>{t('cart.subtotal')}</span><strong>{formatCents(quote.itemsCents + quote.shippingCents)}</strong></div>
        </div>
        <a className={'vb-button vb-commerce-full' + (quote.errors.length ? ' is-disabled' : '')} aria-disabled={quote.errors.length > 0} href={quote.errors.length ? undefined : href('/checkout')}>{t('cart.checkout')} <ArrowRight size={18} className="rtl:-scale-x-100" /></a>
        <a className="vb-commerce-back" href={href('/products')}>{t('cart.continue')}</a>
      </aside>
    </div>
  </div>
}
