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
import { useT, type MessageKey } from '../i18n'

const PROMISES: MessageKey[] = ['sell.p1', 'sell.p2', 'sell.p3', 'sell.p4', 'sell.p5']
// Every shop opens on the free Starter Booth. Premium Booth (SELLER_PLANS in @voxbazaar/shared; billed by Stripe, the API
// checks the price) is chosen later in My Shop Dashboard › Plan, so it is mentioned here without promising extra features.
const PLAN = { name: SELLER_PLANS.starter.name, price: formatCents(SELLER_PLANS.starter.priceCents) }

export function SellPage() {
  const t = useT()
  const PREMIUM = t('sell.premium', { name: SELLER_PLANS.premium.name, price: formatCents(SELLER_PLANS.premium.priceCents) })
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
    if (form.shopName.trim().length < 3) bad.shopName = t('sell.shopNameShort')
    if (!user) {
      if (!form.fullName.trim()) bad.fullName = t('sell.enterName')
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim())) bad.email = t('sell.enterEmail')
      if (!/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(form.password)) bad.password = t('sell.passwordRule')
    }
    setLocalErrs(bad)
    if (Object.keys(bad).length) return
    if (!agree) return setError({ message: t('sell.acceptPolicy') })
    setBusy(true)
    try { const res = await api.seller.apply(user ? { shopName: form.shopName } : form); setUser(res.user); navigate('/studio?welcome=1') }
    catch (err) { setError(err) } finally { setBusy(false) }
  }
  const input = (k: Field, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => <label>{label}<input value={form[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={!!errs[k]} {...props} /><FieldError message={errs[k]} /></label>

  return <div className="vb-container vb-page vb-sell-page">
    <div className="vb-sell-grid">
      <div>
        <span className="vb-eyebrow">{t('nav.openShop')}</span>
        <h1 className="vb-sell-title">{t.rich('sell.pageTitle', { em: <em>{t('sell.titleEm')}</em> })}</h1>
        <p className="vb-sell-lead">{t.rich('sell.lead', { address: <bdi>{boothAddress(siteOrigin, 'your-name')}</bdi> })}</p>
        <ol className="vb-promise-list">{PROMISES.map((p, i) => <li key={p}><span>{String(i + 1).padStart(2, '0')}</span>{t(p)}</li>)}</ol>
        <h2 className="vb-subhead">{t('sell.plans')}</h2>
        <div className="vb-plan-grid"><div className="vb-plan"><b>{PLAN.name}</b><strong>{PLAN.price}</strong><p>{t('sell.planText')}</p></div></div>
        <p className="vb-commerce-muted">{t('sell.starts', { plan: PLAN.name, premium: PREMIUM })}</p>
        <p className="vb-commerce-muted">{t('sell.fee')}</p>
        <div className="vb-founding" id="founding"><BadgeCheck size={22} /><div><b>{t('sell.founding')}</b><p>{t('sell.foundingBody')}</p></div></div>
      </div>

      <aside className="vb-form-panel vb-sell-form">
        {alreadySeller ? <div className="vb-message vb-message-flat"><Store size={34} /><h2>{t('sell.already')}</h2><p>{t('sell.alreadyBody')}</p><a className="vb-button" href={href(user.role === 'admin' ? '/admin' : '/studio')}>{t('sell.goDashboard')} <ArrowRight size={17} className="rtl:-scale-x-100" /></a></div> :
          <form onSubmit={submit} noValidate>
            <h2>{t('sell.start')}</h2>
            <p className="vb-commerce-muted">{t('sell.four')}</p>
            <FormAlert error={error && !Object.keys(errs).length ? error : null} />
            {input('shopName', t('sell.shopName'), { placeholder: t('sell.placeholder'), maxLength: 60 })}
            <p className="vb-slug-preview">{t.rich('sell.address', { address: <b><bdi>{boothAddress(siteOrigin, slugify(form.shopName))}</bdi></b> })}</p>
            {!user && <>
              <h3 className="vb-form-section">{t('sell.account')}</h3>
              {input('fullName', t('sell.yourName'), { autoComplete: 'name' })}
              {input('email', t('sell.email'), { type: 'email', autoComplete: 'email' })}
              {input('password', t('sell.password'), { type: 'password', autoComplete: 'new-password' })}
              <small className="vb-commerce-muted">{t.rich('sell.signInFirst', { link: <a href={href('/login?next=/sell')}>{t('sell.signInLink')}</a> })}</small>
            </>}
            <div className="vb-form-note">{t('sell.note')}</div>
            <label className="vb-check-row"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> {t.rich('sell.agree', { seller: <a href={href('/help/seller-policy')}>{t('sell.sellerPolicy')}</a>, prohibited: <a href={href('/help/prohibited-items')}>{t('sell.prohibited')}</a> })}</label>
            <button className="vb-button" type="submit" disabled={busy}>{busy ? t('sell.creating') : t('nav.openShop')}</button>
            <p className="vb-next-steps"><CheckCircle2 size={15} /> {t('sell.next')}</p>
          </form>}
      </aside>
    </div>
  </div>
}
