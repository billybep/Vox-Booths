'use client'
import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from 'react'
import { ArrowLeft, CheckCircle2, CreditCard, ImagePlus, Lock, MapPin, ShieldCheck, Star, Truck } from 'lucide-react'
import { US_STATES, checkoutState } from '@voxbazaar/shared'
import { api } from '../api'
import { config } from '../config'
import { Media } from '../components/Cards'
import { PageIntro } from '../components/Layout'
import { ErrorState, FieldError, FormAlert, LoadingBlock, statusLabel } from '../components/ui'
import { CHECKOUT_ERRORS, CHECKOUT_RESUME_ERRORS, explainError } from '../lib/apiErrors'
import { StarInput } from '../components/Reviews'
import { useCart } from '../state/cart'
import { useSession } from '../state/session'
import { EmptyBag, useQuote } from './Cart'
import { useResource, fieldErrors } from '../lib/useResource'
import { formatCents, formatDate, processingLabel } from '../lib/format'
import { loadStripe } from '../lib/stripe'
import { href, navigate } from '../lib/router'
import { createCheckoutSubmission } from '../lib/checkoutSubmission'
import { hasSecurePaymentCrypto, SecureContextRequiredError } from '../lib/secureRandom'

// Shared across page remounts; the server serializes any remaining cross-tab retries by key.
const checkoutSubmission = createCheckoutSubmission({ create: (body, key, recoveryOnly) => api.orders.create(body, key, recoveryOnly) })

const LAST_ORDER = 'voxbazaar-last-order'
const rememberOrder = (id: string, key: string) => { try { sessionStorage.setItem(LAST_ORDER, JSON.stringify({ id, key })) } catch {} }
const recallKey = (id: string): string | null => { try { const o = JSON.parse(sessionStorage.getItem(LAST_ORDER) || 'null'); return o?.id === id ? o.key : null } catch { return null } }

type Form = { email: string; fullName: string; phone: string; line1: string; line2: string; city: string; state: string; zip: string }

/** Stripe Payment Element: cards, Apple Pay, Google Pay and Link in one form. */
function PaymentStep({ order, clientSecret, accessKey, contact, onComplete }: { order: any; clientSecret: string; accessKey: string; contact: { email: string; fullName: string }; onComplete: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const stripeRef = useRef<{ stripe: any; elements: any } | null>(null)
  const paying = useRef(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [state, setState] = useState({ ready: false, busy: false, error: '' })
  useEffect(() => {
    let alive = true
    let el: any
    stripeRef.current = null
    setState({ ready: false, busy: false, error: '' })
    loadStripe().then((stripe) => {
      if (!alive) return
      const elements = stripe.elements({ clientSecret, appearance: { theme: 'stripe', variables: { colorPrimary: '#1B63E0', fontFamily: 'Inter, system-ui, sans-serif', borderRadius: '10px' } } })
      el = elements.create('payment', { layout: 'tabs', wallets: { applePay: 'auto', googlePay: 'auto' }, defaultValues: { billingDetails: { name: contact.fullName, email: contact.email } } })
      el.mount(ref.current)
      el.on('ready', () => alive && setState((s) => ({ ...s, ready: true })))
      el.on('loaderror', () => alive && setState((s) => ({ ...s, ready: false, error: 'Could not load the secure payment form. Retry loading payment.' })))
      stripeRef.current = { stripe, elements }
    }).catch((e: Error) => alive && setState((s) => ({ ...s, error: e.message })))
    return () => { alive = false; stripeRef.current = null; el?.destroy() }
  }, [clientSecret, loadAttempt])
  const pay = async () => {
    if (paying.current || !state.ready || !stripeRef.current) return
    paying.current = true
    setState((s) => ({ ...s, busy: true, error: '' }))
    try {
      if (!hasSecurePaymentCrypto()) throw new SecureContextRequiredError()
      const { stripe, elements } = stripeRef.current!
      const returnUrl = `${window.location.origin}/orders/${encodeURIComponent(order.id)}?placed=1&key=${encodeURIComponent(accessKey)}`
      const result = await stripe.confirmPayment({ elements, confirmParams: { return_url: returnUrl }, redirect: 'if_required' })
      if (result.error) throw new Error(result.error.message || 'Payment could not be confirmed. Please try again.')
      onComplete()
      navigate(`/orders/${encodeURIComponent(order.id)}?placed=1&key=${encodeURIComponent(accessKey)}`)
    } catch (error: any) {
      paying.current = false
      setState((s) => ({ ...s, busy: false, error: error?.message || 'Payment could not be confirmed. Please try again.' }))
    }
  }
  return <section className="vb-commerce-card vb-commerce-form" aria-busy={state.busy}>
    <h2><CreditCard size={21} /> Payment</h2>
    <p className="vb-commerce-muted">Order <b>{order.id}</b> is reserved. Complete payment to send it to the makers.</p>
    <div ref={ref} className="vb-payment-element" />
    {!state.ready && !state.error && <p role="status">Loading secure payment options…</p>}
    {state.error && <FormAlert error={{ message: state.error }} />}
    {state.error && !state.ready && <button type="button" className="vb-outline-button" onClick={() => setLoadAttempt(a => a + 1)}>Retry loading payment</button>}
    <button type="button" className="vb-button vb-commerce-full" onClick={pay} disabled={!state.ready || state.busy}><Lock size={16} /> {state.busy ? 'Processing…' : `Pay ${formatCents(order.totalCents)}`}</button>
    <p className="vb-secure-note"><Lock size={14} /> Payments are processed securely by Stripe. VoxBooths never sees or stores your card number.</p>
  </section>
}

export function CheckoutPage() {
  const cart = useCart()
  const { user, ready: sessionReady } = useSession()
  const submitting = useRef(false)
  const finished = useRef(false)
  const [form, setForm] = useState<Form>({ email: '', fullName: '', phone: '', line1: '', line2: '', city: '', state: '', zip: '' })
  const [status, setStatus] = useState<{ busy: boolean; error: any }>({ busy: false, error: null })
  const [recoveryPickup, setRecoveryPickup] = useState(false)
  // Chosen live carrier rate per shop (quote id). The API keeps the amounts; the page only sends the ids back.
  const [rateChoice, setRateChoice] = useState<Record<string, string>>({})
  const [rateRefresh, setRateRefresh] = useState(0)
  const streetReady = !!(form.line1.trim() && form.city.trim() && form.state && /^\d{5}(-\d{4})?$/.test(form.zip.trim()))
  const { quote, error, loading } = useQuote(streetReady ? { state: form.state, zip: form.zip, line1: form.line1, line2: form.line2, city: form.city } : { state: form.state, zip: form.zip }, rateChoice, rateRefresh)
  const set = (k: keyof Form, v: string) => setForm((f) => ({ ...f, [k]: v }))
  const errs = fieldErrors(status.error)
  useEffect(() => { if (user) setForm((f) => ({ ...f, email: f.email || user.email, fullName: f.fullName || user.fullName })) }, [user])

  if (!cart.ready || !sessionReady) return <div className="vb-container vb-page min-h-screen"><LoadingBlock label="Preparing checkout…" /></div>
  if (!cart.items.length) return <div className="vb-container vb-page"><EmptyBag /></div>
  if (loading && !quote) return <div className="vb-container vb-page min-h-screen"><LoadingBlock label="Preparing checkout…" /></div>
  if (error) return <div className="vb-container vb-page"><ErrorState error={error} /></div>
  const recoveryOnly = quote.errors.length > 0
  // A reservation may have consumed the final item before its response was lost. Keep the form accessible;
  // the server only replays a matching existing intent in this mode. Never trust this quote to create an order.
  const needsAddress = recoveryOnly ? !recoveryPickup : quote.shops.some((s: any) => s.delivery === 'ship')
  // Every shop showing live rates sends the rate it shows (the buyer's pick, or the cheapest the API selected).
  const shippingChoice = Object.fromEntries(quote.shops.filter((g: any) => g.selectedQuoteId).map((g: any) => [g.shopId, { quoteId: g.selectedQuoteId }]))
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting.current || finished.current || loading || !sessionReady) return
    if (status.error?.code === 'CHECKOUT_EXPIRED') return
    submitting.current = true
    setStatus({ busy: true, error: null })
    try {
      const { order, accessKey, payment } = await checkoutSubmission.submit({
        items: cart.payload, delivery: cart.delivery,
        contact: { email: form.email, fullName: form.fullName, phone: form.phone },
        address: needsAddress ? { line1: form.line1, line2: form.line2, city: form.city, state: form.state, zip: form.zip } : { state: form.state, zip: form.zip },
        ...(!recoveryOnly && Object.keys(shippingChoice).length ? { shipping: shippingChoice } : {}),
      }, JSON.stringify([config.apiUrl, user?.id || 'guest', cart.checkoutIntentId]), recoveryOnly)
      finished.current = true
      rememberOrder(order.id, accessKey)
      // The URL preserves the existing order reference across refresh, even with sessionStorage blocked.
      // Keep the bag until that reference has loaded; a refresh during navigation can safely retry the original key.
      navigate(`/orders/${encodeURIComponent(order.id)}?placed=1&bag=${encodeURIComponent(cart.checkoutIntentId)}&key=${encodeURIComponent(accessKey)}${payment?.clientSecret ? '&pay=1' : ''}`)
    } catch (err: any) {
      // A chosen carrier rate expired or no longer fits the bag: ask for fresh rates and let the buyer review them.
      if (err?.code === 'SHIPPING_RATE_EXPIRED' || err?.code === 'SHIPPING_RATE_CHANGED') { setRateChoice({}); setRateRefresh((n) => n + 1) }
      setStatus({ busy: false, error: explainError(err, CHECKOUT_ERRORS) })
      setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 50)
    } finally { submitting.current = false }
  }
  const restart = async () => {
    if (submitting.current) return
    submitting.current = true
    try { if (await checkoutSubmission.restartExpired()) setStatus({ busy: false, error: null }) }
    catch (error) { setStatus({ busy: false, error: explainError(error, CHECKOUT_ERRORS) }) }
    finally { submitting.current = false }
  }
  const input = (k: keyof Form, label: string, props: InputHTMLAttributes<HTMLInputElement> & { wide?: boolean } = {}) => {
    const { wide, ...rest } = props
    return <label className={wide ? 'wide' : ''}>{label}<input value={form[k]} onChange={(e) => set(k, e.target.value)} disabled={status.busy} aria-invalid={!!errs[k]} {...rest} /><FieldError message={errs[k]} /></label>
  }

  return <div className="vb-container vb-page vb-commerce-page">
    <a className="vb-commerce-back vb-back-top" href={href('/cart')}><ArrowLeft size={15} /> Back to bag</a>
    <PageIntro title="Checkout" description="One payment. Each maker receives their own order and ships it separately." />
    {recoveryOnly && <><FormAlert error={{ message: `${quote.errors[0].message} If you already submitted checkout, enter the same details to recover it. This will not create a new order.` }} />
      <label><input type="checkbox" checked={recoveryPickup} disabled={status.busy} onChange={e => setRecoveryPickup(e.target.checked)} /> My original checkout was pickup only</label>
      <a className="vb-outline-button" href={href('/cart')}>Review your bag</a></>}
    {status.error && !Object.keys(errs).length && <FormAlert error={status.error} />}
    {Object.keys(errs).length > 0 && <FormAlert error={{ message: 'Please check the highlighted fields.' }} />}
    <form className="vb-commerce-columns" onSubmit={submit} aria-busy={status.busy} noValidate>
      <div className="vb-checkout-main">
        <section className="vb-commerce-card vb-commerce-form">
          <h2>Contact</h2>
          <div className="vb-commerce-form-grid">
            {input('email', 'Email', { type: 'email', autoComplete: 'email', required: true, wide: true })}
            {input('fullName', 'Full name', { autoComplete: 'name', required: true })}
            {input('phone', 'Phone (optional, for delivery updates)', { type: 'tel', autoComplete: 'tel' })}
          </div>
          {!user && <p className="vb-commerce-muted">Checking out as a guest. <a href={href('/login?next=/checkout')}>Sign in</a> to track orders in your account.</p>}
        </section>

        <section className="vb-commerce-card vb-commerce-form">
          <h2>{needsAddress ? 'Shipping address' : 'Billing location'}</h2>
          {!needsAddress && <p className="vb-commerce-muted">All items are local pickup. We only need your state and ZIP to calculate sales tax.</p>}
          <div className="vb-commerce-form-grid">
            {needsAddress && input('line1', 'Street address', { autoComplete: 'address-line1', required: true, wide: true })}
            {needsAddress && input('line2', 'Apartment, suite (optional)', { autoComplete: 'address-line2', wide: true })}
            {needsAddress && input('city', 'City', { autoComplete: 'address-level2', required: true })}
            <label>State<select value={form.state} onChange={(e) => set('state', e.target.value)} disabled={status.busy} autoComplete="address-level1" aria-invalid={!!errs.state}><option value="">Select a state</option>{Object.entries(US_STATES as Record<string, string>).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select><FieldError message={errs.state} /></label>
            {input('zip', 'ZIP code', { inputMode: 'numeric', autoComplete: 'postal-code', maxLength: 10, required: true })}
          </div>
          <p className="vb-commerce-muted">VoxBooths currently delivers within the United States.</p>
        </section>

        <section className="vb-commerce-card">
          <h2>Delivery</h2>
          {quote.shops.map((g: any) => { const n = g.items.reduce((a: number, l: any) => a + l.quantity, 0); return <div className={'vb-commerce-shipping-option' + (g.shippingOptions?.length ? ' flex-wrap' : '')} key={g.shopId}>{g.delivery === 'pickup' ? <MapPin size={21} /> : <Truck size={21} />}
            <div><b>{g.shop.name} · {n} {n === 1 ? 'item' : 'items'}</b>
              <small>{g.delivery === 'pickup' ? `Local pickup in ${g.shop.city}, ${g.shop.state}. The maker will message you a pickup time.` : `Ships from ${g.shop.city}, ${g.shop.state} · ready in ${processingLabel(g.processingDays)} · ${g.shippingCents ? formatCents(g.shippingCents) : 'Free shipping'}`}</small></div>
            <a href={href('/cart')}>Change</a>
            {g.delivery === 'ship' && g.shippingOptions?.length > 0 && <fieldset className="mt-3 basis-full border-0 p-0" data-testid={'rates-' + g.shopId}>
              <legend className="mb-2 text-sm font-semibold">Shipping service</legend>
              <div className="grid gap-2">{g.shippingOptions.map((o: any) => { const on = o.quoteId === (g.shippingOptions.some((x: any) => x.quoteId === rateChoice[g.shopId]) ? rateChoice[g.shopId] : g.selectedQuoteId); return <label key={o.quoteId} className={'vb-commerce-method items-center !p-3 text-sm' + (on ? ' chosen' : '')}>
                <input type="radio" name={'rate-' + g.shopId} checked={on} disabled={status.busy || loading} onChange={() => setRateChoice((c) => ({ ...c, [g.shopId]: o.quoteId }))} />
                <span className="flex-1">{o.carrier} {o.service}{o.estimatedDays != null && <small className="block text-muted">Estimated {o.estimatedDays} {o.estimatedDays === 1 ? 'day' : 'days'} in transit</small>}</span>
                <b>{formatCents(o.amountCents)}</b></label> })}</div>
            </fieldset>}</div> })}
        </section>

        <section className="vb-commerce-card vb-commerce-form">
          <h2><CreditCard size={21} /> Payment</h2>
          <p className="vb-commerce-muted">{config.stripePublishableKey ? 'Pay by card, Apple Pay or Google Pay on the next step.' : 'Payments are not enabled in this environment: orders are recorded without charging.'}</p>
          <p className="vb-secure-note"><Lock size={14} /> Payments are processed securely by Stripe. VoxBooths never sees or stores your card number.</p>
        </section>
      </div>

      <aside>
        <div className="vb-commerce-summary">
          <h3>{recoveryOnly ? 'Existing checkout recovery' : 'Order summary'}</h3>
          {!recoveryOnly && <>{quote.shops.map((g: any) => <div className="vb-commerce-summary-line" key={g.shopId}><span>{g.shop.name}</span><b>{formatCents(g.subtotalCents + g.shippingCents)}</b></div>)}
          <div className="vb-commerce-summary-line vb-line-top"><span>Items</span><b>{formatCents(quote.itemsCents)}</b></div>
          <div className="vb-commerce-summary-line"><span>Shipping</span><b>{quote.shippingCents ? formatCents(quote.shippingCents) : 'Free'}</b></div>
          <div className="vb-commerce-summary-line"><span>Sales tax{quote.taxRegion ? ` (${quote.taxRegion})` : ''}</span><b>{quote.taxEstimated ? 'Enter your state' : formatCents(quote.taxCents)}</b></div>
          <div className="vb-commerce-total"><span>Total</span><strong>{formatCents(quote.totalCents)}</strong></div>
          <small>Sales tax is collected by VoxBooths as the marketplace facilitator where required.</small></>}
          {recoveryOnly && <p>Recover the existing order to see its reserved items and total.</p>}
        </div>
        {status.busy && <p role="status">Reserving your order. Please wait…</p>}
        {status.error && status.error.code !== 'CHECKOUT_EXPIRED' && <p className="vb-commerce-muted">Your bag is saved. Retrying unchanged details recovers the same checkout.</p>}
        {status.error?.code === 'CHECKOUT_EXPIRED'
          ? <button className="vb-button vb-commerce-full" type="button" onClick={restart}>Start a new checkout</button>
          : <button className="vb-button vb-commerce-full" type="submit" disabled={status.busy || loading}><Lock size={16} /> {status.busy ? 'Placing order…' : status.error ? 'Retry checkout' : recoveryOnly ? 'Recover existing checkout' : config.stripePublishableKey ? `Continue to payment · ${formatCents(quote.totalCents)}` : `Place order · ${formatCents(quote.totalCents)}`}</button>}
        <p className="vb-secure-note"><ShieldCheck size={14} /> Covered by the <a href={href('/help/buyer-promise')}>VoxBooths Buyer Promise</a>.</p>
      </aside>
    </form>
  </div>
}

const MAX_REVIEW_PHOTOS = 3

const SHIPMENT_LABELS: Record<string, string> = { label_purchased: 'Label created', in_transit: 'In transit', delivered: 'Delivered', returned: 'Returned to sender', failure: 'Delivery problem' }

/** Carrier tracking for a shop order that has a VoxBooths label (Shippo). The link opens the carrier's own page. */
function ShipmentLine({ shipment: s }: { shipment: { carrier: string; service: string; trackingNumber: string; trackingUrl: string | null; status: string } }) {
  return <p className="vb-commerce-muted mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="shipment-line">
    <Truck size={15} aria-hidden="true" className="shrink-0" />
    <span>{SHIPMENT_LABELS[s.status] || 'Shipping'} · {s.carrier}{s.service ? ` ${s.service}` : ''} · <span className="break-all">{s.trackingNumber}</span></span>
    {s.trackingUrl && <a className="font-semibold text-vb-blue-text underline-offset-2 hover:underline" href={s.trackingUrl} target="_blank" rel="noopener noreferrer">Track package<span className="sr-only"> (opens the carrier’s site)</span></a>}
  </p>
}

function ReviewForm({ vo, item, accessKey, onDone }: { order: any; vo: any; item: any; accessKey: string | null; onDone: () => void }) {
  const [rating, setRating] = useState(0), [body, setBody] = useState(''), [error, setError] = useState<any>(null), [busy, setBusy] = useState(false)
  // WP8: up to 3 photos, each uploaded when picked (POST /api/reviews/photos), sent as URLs with the review.
  const [photos, setPhotos] = useState<string[]>([]), [uploading, setUploading] = useState(false)
  const base = 'rv-' + vo.id + item.productId
  const pick = async (files: FileList | null) => {
    const room = MAX_REVIEW_PHOTOS - photos.length
    const chosen = Array.from(files || []).slice(0, room)
    if (!chosen.length) return
    setUploading(true); setError(null)
    try {
      for (const file of chosen) {
        const { url } = await api.reviews.uploadPhoto(file, { vendorOrderId: vo.id, key: accessKey })
        setPhotos((list) => (list.length < MAX_REVIEW_PHOTOS ? [...list, url] : list))
      }
    } catch (err) { setError(err) } finally { setUploading(false) }
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null)
    try { await api.reviews.create({ vendorOrderId: vo.id, productId: item.productId, rating, body, key: accessKey, ...(photos.length ? { photos } : {}) }); onDone() } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const errs = fieldErrors(error)
  return <form className="vb-review-form" onSubmit={submit}>
    <b>Review {item.title}</b>
    <StarInput value={rating} onChange={setRating} />
    <FieldError message={errs.rating} />
    <label className="vb-sr-only" htmlFor={base}>Your review</label>
    <textarea id={base} rows={3} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What did you love? How was the quality, packaging, communication?" />
    <div className="flex flex-col gap-2" data-review-photo-picker>
      <span id={base + '-photos'} className="text-sm font-semibold text-ink">Photos <small className="font-normal text-muted">(optional, up to {MAX_REVIEW_PHOTOS})</small></span>
      {photos.length > 0 && <ul aria-labelledby={base + '-photos'} className="m-0 flex list-none flex-wrap gap-2 p-0">
        {photos.map((src, i) => <li key={src} className="relative">
          <img src={src} alt={`Your photo ${i + 1}`} className="size-20 rounded-lg border border-line object-cover" />
          <button type="button" className="vbx-btn-outline mt-1 min-h-9 w-20 px-2 text-xs" onClick={() => setPhotos((list) => list.filter((x) => x !== src))}>Remove<span className="sr-only"> photo {i + 1}</span></button>
        </li>)}
      </ul>}
      {photos.length < MAX_REVIEW_PHOTOS && <label className="vbx-btn-outline min-h-11 w-fit cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-vb-blue">
        <ImagePlus size={16} aria-hidden="true" /> {uploading ? 'Uploading…' : photos.length ? 'Add another photo' : 'Add photos'}
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" disabled={uploading || busy} aria-describedby={base + '-photos'}
          onChange={(e) => { const input = e.currentTarget; pick(input.files).finally(() => { input.value = '' }) }} />
      </label>}
      <FieldError message={errs.photos || errs.file} />
    </div>
    {error && !errs.rating && !errs.photos && !errs.file && <FormAlert error={error} />}
    <button className="vb-outline-button" type="submit" disabled={busy || uploading || !rating}>{busy ? 'Posting…' : 'Post review'}</button>
  </form>
}

export function OrderPage({ id, params }: { id: string; params: URLSearchParams }) {
  const cart = useCart()
  const key = params.get('key') || recallKey(id)
  const res = useResource<any>(() => api.orders.get(id, key || undefined), [id, key])
  const [resume, setResume] = useState<{ id: string; busy: boolean; error: any; data: any }>({ id: '', busy: false, error: null, data: null })
  const resuming = useRef(false), automatic = useRef('')
  const payRequested = params.get('pay') === '1', bagReference = params.get('bag')
  const resumePayment = async () => {
    if (resuming.current) return
    resuming.current = true
    setResume({ id, busy: true, error: null, data: null })
    try {
      if (!hasSecurePaymentCrypto()) throw new SecureContextRequiredError()
      const data = await api.orders.resume(id, key || undefined)
      if (data?.order?.id !== id || !data.accessKey || !data.payment?.mode) throw new Error('Payment recovery could not be confirmed. Try resuming this order again.')
      rememberOrder(id, data.accessKey)
      res.setData(data.order)
      setResume({ id, busy: false, error: null, data })
    } catch (error) {
      setResume({ id, busy: false, error: explainError(error, CHECKOUT_RESUME_ERRORS), data: null })
      res.reload()
    } finally { resuming.current = false }
  }
  useEffect(() => {
    // Clear only the bag that created this URL, after the recoverable order reference has loaded.
    if (res.data?.id === id && bagReference && cart.checkoutIntentId === bagReference) cart.clear()
  }, [id, res.data?.id, bagReference, cart.checkoutIntentId, cart.clear])
  useEffect(() => {
    if (payRequested && res.data?.id === id && checkoutState(res.data.payment) === 'active' && automatic.current !== id) {
      automatic.current = id
      void resumePayment()
    }
  }, [id, key, payRequested, res.data?.id, res.data?.payment?.status, res.data?.payment?.reconciliationRequired])
  const placed = params.get('placed') === '1'
  if (res.loading && !res.data) return <div className="vb-container vb-page min-h-screen"><LoadingBlock label="Loading your order…" /></div>
  if (res.error) return <div className="vb-container vb-page"><ErrorState error={res.error} title={res.error.status === 403 ? 'Sign in to see this order' : undefined} /></div>
  const o = res.data
  const state = checkoutState(o.payment)
  const awaitingPayment = state === 'active', paid = state === 'paid', review = state === 'review'
  const recovery = resume.id === id ? resume : null
  return <div className="vb-container vb-page vb-commerce-page vb-order-page">
    {review && <FormAlert error={{ message: CHECKOUT_ERRORS.PAYMENT_RECONCILIATION_REQUIRED }} />}
    {placed && paid && <div className="vb-commerce-confirm vb-order-confirm"><CheckCircle2 size={44} /><h1>Thank you, your order is in.</h1><p>A confirmation has been sent to <b>{o.email}</b>. Your order went to {o.vendorOrders.length} {o.vendorOrders.length === 1 ? 'maker' : 'makers'}; each will send their own tracking number.</p></div>}
    {awaitingPayment && <><p role="status">We are waiting for payment confirmation from Stripe.</p><button className="vb-outline-button" type="button" onClick={res.reload} disabled={res.loading}>Check payment status</button></>}
    {state === 'expired' && <FormAlert error={{ message: 'This checkout is no longer active. Check your order before starting another checkout.' }} />}
    {recovery?.error && <FormAlert error={recovery.error} />}
    {awaitingPayment && recovery?.busy && <p role="status">Restoring your existing payment…</p>}
    {awaitingPayment && recovery?.data?.payment?.clientSecret && <PaymentStep order={o} clientSecret={recovery.data.payment.clientSecret} accessKey={recovery.data.accessKey}
      contact={{ email: o.email, fullName: o.contact?.fullName || '' }} onComplete={() => { setResume({ id, busy: false, error: null, data: { payment: { status: 'processing' } } }); res.reload() }} />}
    {awaitingPayment && !recovery?.busy && !recovery?.data?.payment?.clientSecret && recovery?.data?.payment?.status !== 'processing' &&
      <button className="vb-button" type="button" onClick={resumePayment}>Resume payment</button>}
    {!placed && <PageIntro eyebrow="Order" title={`Order ${o.id}`} description={`Placed ${formatDate(o.createdAt)} · ${o.email}`} />}
    <div className="vb-commerce-confirm-number">Order number <strong>{o.id}</strong> · placed {formatDate(o.createdAt)}</div>
    <div className="vb-commerce-order-list">
      {o.vendorOrders.map((v: any, vi: number) => <article className="vb-commerce-card" key={v.id}>
        <div className="vb-commerce-row between"><div><span className="vb-eyebrow">{v.id}</span><h2><a href={href('/shop/' + v.shop.slug)}>{v.shop.name}</a></h2></div><span className="vb-commerce-status">{review ? 'Payment review' : statusLabel(v.status)}</span></div>
        {v.items.map((l: any, li: number) => <div key={l.productId + (l.variant || '') + (l.personalization || '')}>
          <div className="vb-commerce-cart-row"><Media src={l.image} alt="" eager={vi === 0 && li < 3} /><div><strong>{l.title}</strong><p>{[l.variant, l.personalization && `“${l.personalization}”`, `Qty ${l.quantity}`].filter(Boolean).join(' · ')}</p></div><b>{formatCents(l.lineCents)}</b></div>
          {['delivered', 'picked_up'].includes(v.status) && (v.reviewedProductIds?.includes(l.productId)
            ? <p className="vb-commerce-muted"><Star size={14} fill="currentColor" /> Thanks for reviewing this item.</p>
            : <ReviewForm order={o} vo={v} item={l} accessKey={key} onDone={res.reload} />)}
        </div>)}
        <p className="vb-commerce-muted">{v.delivery === 'pickup' ? `Local pickup in ${v.shop.city}, ${v.shop.state}` : `Ships from ${v.shop.city}, ${v.shop.state} · ready in ${processingLabel(v.processingDays)}`}{v.tracking && !v.shipment ? ` · ${v.carrier} tracking ${v.tracking}` : ''}</p>
        {v.shipment && <ShipmentLine shipment={v.shipment} />}
      </article>)}
    </div>
    <div className="vb-commerce-summary vb-order-totals">
      <div className="vb-commerce-summary-line"><span>Items</span><b>{formatCents(o.itemsCents)}</b></div>
      <div className="vb-commerce-summary-line"><span>Shipping</span><b>{formatCents(o.shippingCents)}</b></div>
      <div className="vb-commerce-summary-line"><span>Sales tax</span><b>{formatCents(o.taxCents)}</b></div>
      {o.refunds?.length > 0 && <div className="vb-commerce-summary-line"><span>Refunded</span><b>−{formatCents(o.refunds.reduce((a: number, r: any) => a + r.amountCents, 0))}</b></div>}
      <div className="vb-commerce-total"><span>{paid ? 'Total paid' : 'Order total'}</span><strong>{formatCents(o.totalCents)}</strong></div>
    </div>
    <div className="vb-commerce-actions"><a className="vb-button" href={href('/products')}>Continue shopping</a><a className="vb-outline-button" href={href('/account')}>My Orders</a></div>
  </div>
}
