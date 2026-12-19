'use client'
import { useState, type FormEvent, type InputHTMLAttributes } from 'react'
import { ArrowRight, BadgeCheck, CheckCircle2, Store } from 'lucide-react'
import { api } from '../api'
import { useSession } from '../state/session'
import { fieldErrors } from '../lib/useResource'
import { FieldError, FormAlert } from '../components/ui'
import { slugify } from '../lib/format'
import { SELLER_PLANS, formatCents } from '@voxbazaar/shared'
import { config } from '../config'
import { href, navigate } from '../lib/router'
import { boothAddress, useSiteOrigin } from '../lib/origin'

const PROMISES = ['Open your booth in minutes.', 'No technical skills required.', 'Your own branded storefront.', 'Sell to customers across the United States.', 'Manage products, orders, and payments from one simple dashboard.']
// Every shop opens on the free Starter Booth. Premium Booth (SELLER_PLANS in @voxbazaar/shared; billed by Stripe, the API
// checks the price) is chosen later in My Shop Dashboard › Plan, so it is mentioned here without promising extra features.
const PLAN = { name: SELLER_PLANS.starter.name, price: formatCents(SELLER_PLANS.starter.priceCents), text: 'Basic storefront, product photos and videos, order management, standard marketplace visibility.' }
const PREMIUM = `${SELLER_PLANS.premium.name} (${formatCents(SELLER_PLANS.premium.priceCents)} a month, cancel anytime)`

export function SellPage() {
  const { user, setUser } = useSession()
  // Quick signup (WP3): name, email, password and a shop name. What you make, city and state are added later in
  // My Shop Dashboard › Booth settings; POST /api/seller/applications treats them as optional.
  const [form, setForm] = useState({ shopName: '', fullName: '', email: '', password: '' })
  const [agree, setAgree] = useState(false), [error, setError] = useState<any>(null), [busy, setBusy] = useState(false)
  // Checks the form can make on its own, so the seller is told before a request goes out. The API applies the same
  // rules server-side; these only save a round trip.
  const [localErrs, setLocalErrs] = useState<Record<string, string>>({})
  type Field = keyof typeof form
  const set = (k: Field, v: string) => {
    setForm((f) => ({ ...f, [k]: v }))
    setLocalErrs(({ [k]: _cleared, ...rest }) => rest)
  }
  const errs: Record<string, string> = { ...fieldErrors(error), ...localErrs }
  const alreadySeller = user && user.role !== 'buyer'
  const siteOrigin = useSiteOrigin()

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    const bad: Record<string, string> = {}
    if (form.shopName.trim().length < 3) bad.shopName = 'Shop name must be at least 3 characters'
    if (!user) {
      if (!form.fullName.trim()) bad.fullName = 'Enter your name'
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim())) bad.email = 'Enter a valid email'
      if (!/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(form.password)) bad.password = 'At least 8 characters with a letter and a number'
    }
    setLocalErrs(bad)
    if (Object.keys(bad).length) return
    if (!agree) return setError({ message: 'Please accept the Seller Policy to continue.' })
    setBusy(true)
    try { const res = await api.seller.apply(user ? { shopName: form.shopName } : form); setUser(res.user); navigate('/studio?welcome=1') }
    catch (err) { setError(err) } finally { setBusy(false) }
  }
  const input = (k: Field, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => <label>{label}<input value={form[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={!!errs[k]} {...props} /><FieldError message={errs[k]} /></label>

  return <div className="vb-container vb-page vb-sell-page">
    <div className="vb-sell-grid">
      <div>
        <span className="vb-eyebrow">Open Your Shop</span>
        <h1 className="vb-sell-title">Your Business. Your Booth. <em>Your Marketplace.</em></h1>
        <p className="vb-sell-lead">A branded storefront of your own at {boothAddress(siteOrigin, 'your-name')}, plus a place in the VoxBooths marketplace. No website to build, no technical skills required.</p>
        <ol className="vb-promise-list">{PROMISES.map((p, i) => <li key={p}><span>{String(i + 1).padStart(2, '0')}</span>{p}</li>)}</ol>
        <h2 className="vb-subhead">Booth plans</h2>
        <div className="vb-plan-grid"><div className="vb-plan"><b>{PLAN.name}</b><strong>{PLAN.price}</strong><p>{PLAN.text}</p></div></div>
        <p className="vb-commerce-muted">Every shop starts on the {PLAN.name}. Once your shop is open you can move to {PREMIUM} from My Shop Dashboard › Plan.</p>
        <p className="vb-commerce-muted">A small platform fee applies to successful sales, in addition to payment processing. Payouts go directly to your bank through Stripe.</p>
        <div className="vb-founding" id="founding"><BadgeCheck size={22} /><div><b>VoxBooths Founding Makers</b><p>The first 100 qualified sellers in our Northern Virginia pilot get free shop setup, a Founding Maker badge, onboarding help and featured placement at launch. Any further pilot benefits will be confirmed before launch.</p></div></div>
      </div>

      <aside className="vb-form-panel vb-sell-form">
        {alreadySeller ? <div className="vb-message vb-message-flat"><Store size={34} /><h2>You already have a shop</h2><p>Manage products, orders and payouts in your dashboard.</p><a className="vb-button" href={href(user.role === 'admin' ? '/admin' : '/studio')}>Go to dashboard <ArrowRight size={17} /></a></div> :
          <form onSubmit={submit} noValidate>
            <h2>Start your shop</h2>
            <p className="vb-commerce-muted">Four details to open your booth. Add what you make and your city later in Booth settings.</p>
            <FormAlert error={error && !Object.keys(errs).length ? error : null} />
            {input('shopName', 'Shop name', { placeholder: 'Handmade by Anna', maxLength: 60 })}
            <p className="vb-slug-preview">Your booth address: <b>{boothAddress(siteOrigin, slugify(form.shopName))}</b></p>
            {!user && <>
              <h3 className="vb-form-section">Your account</h3>
              {input('fullName', 'Your name', { autoComplete: 'name' })}
              {input('email', 'Email', { type: 'email', autoComplete: 'email' })}
              {input('password', 'Password', { type: 'password', autoComplete: 'new-password' })}
              <small className="vb-commerce-muted">Already on VoxBooths? <a href={href('/login?next=/sell')}>Sign in first</a>.</small>
            </>}
            <div className="vb-form-note">VoxBooths is open to US-based sellers at launch. Food products aren’t accepted yet. Your home address is never shown publicly; buyers only see your city and state.</div>
            <label className="vb-check-row"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I agree to the <a href={href('/help/seller-policy')}>Seller Policy</a> and <a href={href('/help/prohibited-items')}>Prohibited Items Policy</a>.</label>
            <button className="vb-button" type="submit" disabled={busy}>{busy ? 'Creating your shop…' : 'Open Your Shop'}</button>
            <p className="vb-next-steps"><CheckCircle2 size={15} /> Next: add your city and state, verify your identity, connect payouts and add your first products.</p>
          </form>}
      </aside>
    </div>
  </div>
}
