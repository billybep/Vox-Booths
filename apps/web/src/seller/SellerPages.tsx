'use client'
import { useState, type FormEvent } from 'react'
import { BadgeCheck } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { DashBadge, DashCard, DashEmpty, DashNotice, DashTitle } from '../dashboard/DashboardShell'
import { Async, FieldError, FormAlert, statusLabel } from '../components/ui'
import { Threads } from '../views/Account'
import { ReviewPhotos, Stars, VerifiedPurchase } from '../components/Reviews'
import { formatDate } from '../lib/format'
import { href } from '../lib/router'
import { US_STATES } from '@voxbazaar/shared'

// Overview lives in ./Overview.tsx.

// Products and the product editor live in ./Products.tsx.

// Your Booth lives in ./Booth.tsx.

// Orders live in ./Orders.tsx.

// Shipping lives in ./Shipping.tsx; Payouts in ./Payouts.tsx.

// ---------------- Verification (INFORM Consumers Act) ----------------
export function SellerVerification() {
  const res = useResource(() => api.seller.verification(), [])
  return <Async resource={res} skeleton="list">{(v: any) => <VerificationForm initial={v} />}</Async>
}
function VerificationForm({ initial }: { initial: any }) {
  const [v, setV] = useState<any>(initial)
  const [f, setF] = useState({ businessType: initial.businessType || 'individual', legalName: initial.legalName || '', businessName: initial.businessName || '', phone: initial.phone || '', addressLine1: '', city: '', state: '', zip: '', homeBased: initial.homeBased ?? true, agreement: false })
  const [state, setState] = useState<{ busy: boolean; error: any }>({ busy: false, error: null })
  const set = (k: keyof typeof f, val: string | boolean) => setF((x) => ({ ...x, [k]: val }))
  const errs = fieldErrors(state.error)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setState({ busy: true, error: null })
    try { setV(await api.seller.submitVerification(f)); setState({ busy: false, error: null }) }
    // 409 = VBX_ALREADY_VERIFIED: verified details change only through Marketplace Admin.
    catch (error: any) { setState({ busy: false, error: error?.status === 409 ? { message: 'Contact support to change verified details.' } : error }) }
  }
  return <>
    <DashTitle label="MY SHOP / VERIFICATION" title="Seller verification" description="Tell us who runs this shop. Our team reviews these details. They include the information the INFORM Consumers Act requires of high-volume sellers." />
    <div className="vb-verify-status"><BadgeCheck size={20} /> Status: <DashBadge status={v.status} label={statusLabel(v.status)} />{v.submittedAt && <small>Submitted {formatDate(v.submittedAt)}</small>}</div>
    {v.status === 'verified' ? <DashNotice tone="success">Your shop is verified.</DashNotice> :
      v.status === 'submitted' ? <DashNotice>Thanks. Our team is reviewing your details, usually within 2 business days.</DashNotice> :
      <DashCard title="Business details"><form className="vb-dash-form" onSubmit={submit} noValidate>
        {state.error && !Object.keys(errs).length && <FormAlert error={state.error} />}
        <fieldset className="vb-radio-row"><legend>I sell as</legend>
          <label><input type="radio" checked={f.businessType === 'individual'} onChange={() => set('businessType', 'individual')} /> An individual / sole proprietor</label>
          <label><input type="radio" checked={f.businessType === 'business'} onChange={() => set('businessType', 'business')} /> A registered business</label>
        </fieldset>
        <label>Legal name<input value={f.legalName} onChange={(e) => set('legalName', e.target.value)} autoComplete="name" /><FieldError message={errs.legalName} /></label>
        {f.businessType === 'business' && <label>Registered business name<input value={f.businessName} onChange={(e) => set('businessName', e.target.value)} /></label>}
        <label>Phone<input type="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} autoComplete="tel" /><FieldError message={errs.phone} /></label>
        <label>Business address<input value={f.addressLine1} onChange={(e) => set('addressLine1', e.target.value)} autoComplete="street-address" /></label>
        <div className="vb-dash-form-columns">
          <label>City<input value={f.city} onChange={(e) => set('city', e.target.value)} /></label>
          <label>State<select value={f.state} onChange={(e) => set('state', e.target.value)}><option value="">Select</option>{Object.entries(US_STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
          <label>ZIP<input inputMode="numeric" value={f.zip} onChange={(e) => set('zip', e.target.value)} /></label>
        </div><FieldError message={errs.address} />
        <label className="vb-check-row"><input type="checkbox" checked={f.homeBased} onChange={(e) => set('homeBased', e.target.checked)} /> This is my home address. Keep it private (only city and state are shown on my booth).</label>
        <p className="vb-dash-body-copy">Tax ID and bank details are collected securely by Stripe during payout setup, not here.</p>
        <label className="vb-check-row"><input type="checkbox" checked={f.agreement} onChange={(e) => set('agreement', e.target.checked)} /> I confirm these details are accurate and accept the <a href={href('/help/seller-policy')}>Seller Policy</a>.</label><FieldError message={errs.agreement} />
        <div className="vb-dash-form-actions"><button className="vb-button" type="submit" disabled={state.busy}>{state.busy ? 'Submitting…' : 'Submit for verification'}</button></div>
      </form></DashCard>}
  </>
}

export function SellerMessages() {
  return <><DashTitle label="MY SHOP / MESSAGES" title="Messages" description="Questions from buyers, before and after they order. Aim to reply within 2 business days." /><Threads seller /></>
}

export function SellerReviews() {
  const res = useResource(() => api.seller.reviews(), [])
  const [drafts, setDrafts] = useState<Record<string, string>>({}), [error, setError] = useState<any>(null)
  const reply = async (r: any) => { setError(null); try { const u = await api.seller.replyReview(r.id, drafts[r.id] || ''); res.setData((l: any) => l.map((x: any) => (x.id === u.id ? { ...x, ...u } : x))) } catch (e) { setError(e) } }
  return <>
    <DashTitle label="MY SHOP / REVIEWS" title="Reviews" description="Reviews come only from buyers who received their order. You can reply once, publicly." />
    {error && <FormAlert error={error} />}
    <Async resource={res} skeleton="list">{(list: any[]) => list.length ? <div className="vb-admin-list">{list.map((r: any) => <article key={r.id} className="vb-dash-panel">
      <div className="vb-review-head"><Stars value={r.rating} label={false} /><b>{r.authorName}</b><small>{formatDate(r.createdAt)} · {r.productTitle}</small>{r.verifiedPurchase !== false && <VerifiedPurchase />}</div>
      {r.body && <p className="vb-dash-body-copy">{r.body}</p>}
      <ReviewPhotos photos={r.photos} author={r.authorName} />
      {r.reply ? <div className="vb-review-reply"><b>Your reply</b><p>{r.reply}</p></div>
        : <div className="vb-thread-reply"><label className="vb-sr-only" htmlFor={'rr-' + r.id}>Reply</label><textarea id={'rr-' + r.id} rows={2} maxLength={1000} value={drafts[r.id] || ''} onChange={(e) => setDrafts((d) => ({ ...d, [r.id]: e.target.value }))} placeholder="Thank the buyer or answer their feedback" /><button className="vb-button" onClick={() => reply(r)} disabled={!(drafts[r.id] || '').trim()}>Reply</button></div>}
    </article>)}</div> : <DashCard><DashEmpty title="No reviews yet" description="Buyers can review items after delivery or pickup." /></DashCard>}</Async>
  </>
}
