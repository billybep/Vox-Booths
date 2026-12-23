'use client'
import { useState, type FormEvent, type InputHTMLAttributes } from 'react'
import { ArrowRight, BadgeCheck, Check, CheckCircle2, Store } from 'lucide-react'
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
// checks the price) is chosen later in My Shop Dashboard › Plan. The two cards follow the usual pricing-page pattern
// (side by side, price first, the plan most people take marked), and Premium lists only what it gives today: no
// features are promised that the product does not have yet.
const STARTER_POINTS: MessageKey[] = ['sell.planStorefront', 'sell.planMedia', 'sell.planOrders', 'sell.planVisibility']
const PREMIUM_POINTS: MessageKey[] = ['sell.planEverything', 'sell.planBilling', 'sell.planSwitch']

function PlanCards({ onStart }: { onStart: (() => void) | null }) {
  const t = useT()
  const point = (key: MessageKey) => <li key={key} className="flex gap-2.5"><Check size={17} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue" /><span>{t(key)}</span></li>
  const card = 'relative flex flex-col rounded-2xl border bg-surface p-5 text-start'
  return <ul aria-label={t('sell.plans')} className="m-0 mt-3 grid list-none gap-4 p-0 pt-3 sm:grid-cols-2" data-plans>
    <li className={card + ' border-2 border-vb-blue shadow-[0_8px_24px_rgba(27,99,224,.10)]'}>
      <span className="absolute -top-3 start-5 rounded-full bg-vb-blue px-2.5 py-0.5 text-xs font-semibold text-white">{t('sell.planStartsHere')}</span>
      <h3 className="m-0 text-base font-semibold text-ink">{SELLER_PLANS.starter.name}</h3>
      <p className="m-0 mt-2 font-display text-[34px] font-semibold leading-none text-ink">{formatCents(SELLER_PLANS.starter.priceCents)}</p>
      <p className="m-0 mt-1.5 text-sm text-muted">{t('sell.planNoCard')}</p>
      <ul className="m-0 my-4 flex list-none flex-col gap-2 p-0 text-sm text-ink">{STARTER_POINTS.map(point)}</ul>
      {onStart && <button type="button" onClick={onStart} className="vbx-btn mt-auto min-h-11 justify-center">{t('sell.planStartCta')}</button>}
    </li>
    <li className={card + ' border-line'}>
      <h3 className="m-0 text-base font-semibold text-ink">{SELLER_PLANS.premium.name}</h3>
      <p className="m-0 mt-2 font-display text-[34px] font-semibold leading-none text-ink">{formatCents(SELLER_PLANS.premium.priceCents)}<span className="font-sans text-sm font-normal text-muted"> {t('sell.planPerMonth')}</span></p>
      <p className="m-0 mt-1.5 text-sm text-muted">{t('sell.planCancel')}</p>
      <ul className="m-0 my-4 flex list-none flex-col gap-2 p-0 text-sm text-ink">{PREMIUM_POINTS.map(point)}</ul>
      <p className="m-0 mt-auto rounded-xl bg-canvas px-3 py-2.5 text-[13px] leading-snug text-muted">{t('sell.planLater')}</p>
    </li>
  </ul>
}

export function SellPage() {
  const t = useT()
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
        <PlanCards onStart={alreadySeller ? null : () => { const el = document.getElementById('shop-name'); el?.scrollIntoView({ behavior: 'smooth', block: 'center' }); el?.focus({ preventScroll: true }) }} />
        <p className="vb-commerce-muted">{t('sell.fee')}</p>
        <div className="vb-founding" id="founding"><BadgeCheck size={22} /><div><b>{t('sell.founding')}</b><p>{t('sell.foundingBody')}</p></div></div>
      </div>

      <aside className="vb-form-panel vb-sell-form">
        {alreadySeller ? <div className="vb-message vb-message-flat"><Store size={34} /><h2>{t('sell.already')}</h2><p>{t('sell.alreadyBody')}</p><a className="vb-button" href={href(user.role === 'admin' ? '/admin' : '/studio')}>{t('sell.goDashboard')} <ArrowRight size={17} className="rtl:-scale-x-100" /></a></div> :
          <form onSubmit={submit} noValidate>
            <h2>{t('sell.start')}</h2>
            <p className="vb-commerce-muted">{t('sell.four')}</p>
            <FormAlert error={error && !Object.keys(errs).length ? error : null} />
            {input('shopName', t('sell.shopName'), { id: 'shop-name', placeholder: t('sell.placeholder'), maxLength: 60 })}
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
