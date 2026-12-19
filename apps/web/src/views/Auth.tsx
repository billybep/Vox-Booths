'use client'
import { useEffect, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react'
import { useSession } from '../state/session'
import { api } from '../api'
import { fieldErrors } from '../lib/useResource'
import { config } from '../config'
import { href, navigate } from '../lib/router'
import { safeNextPath } from '../lib/safeNext'
import { Brand } from '../components/Layout'
import { useCaptcha } from '../components/Captcha'

type Params = URLSearchParams | null | undefined
type FormError = { message: string; code?: string; details?: { field?: string; message: string }[] } | null

function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return <main className="vx-auth-page" id="main">
    <div className="vx-auth-shell">
      <aside className="vx-auth-aside">
        {/* The site logo (same component as the header), on a white plate: its wordmark is dark navy. */}
        <div className="vx-auth-brand"><Brand /></div>
        <div className="vx-auth-aside-content">
          <span className="vx-eyebrow">YOUR BUSINESS. YOUR BOOTH. YOUR MARKETPLACE.</span>
          <h1>Every maker has a story.</h1>
          <p>Discover independent makers, shop handmade goods and open your own branded storefront.</p>
        </div>
        <span className="vx-auth-caption">Made for independent makers across the United States.</span>
      </aside>
      <section className="vx-auth-content">
        {/* Phones hide the brand panel, so the logo moves above the form there. */}
        <div className="vx-auth-mobile-brand"><Brand /></div>
        <a href={href('/')} className="vx-back-link">← Back to marketplace</a>
        <div className="vx-auth-form-wrap">
          <div className="vx-auth-heading"><span className="vx-eyebrow">VOXBOOTHS ACCOUNT</span><h2>{title}</h2><p>{subtitle}</p></div>
          {children}
        </div>
      </section>
    </div>
  </main>
}

function Field({ label, id, error, ...props }: { label: string; id: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return <div className="vx-field"><label htmlFor={id}>{label}</label><input id={id} className="vx-input" aria-invalid={!!error} aria-describedby={error ? id + '-err' : undefined} {...props} />{error && <small className="vx-error-inline" id={id + '-err'}>{error}</small>}</div>
}

const nextPath = safeNextPath

export function LoginPage({ params }: { params?: Params }) {
  const { login } = useSession()
  const captcha = useCaptcha()
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [visible, setVisible] = useState(false)
  const [error, setError] = useState<FormError>(null), [busy, setBusy] = useState(false)
  const [totp, setTotp] = useState(''), [needsMfa, setNeedsMfa] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true)
    try { const u = await login({ email, password, ...(needsMfa ? { totp } : {}), ...(captcha.token ? { captchaToken: captcha.token } : {}) }); navigate(nextPath(params) || (u.role === 'admin' ? '/admin' : u.role === 'seller' ? '/studio' : '/account')) }
    catch (err: any) { if (err.code === 'STAFF_MFA_REQUIRED' || err.code === 'INVALID_MFA') setNeedsMfa(true); setError(err); captcha.reset() } finally { setBusy(false) }
  }
  return <AuthLayout title="Welcome back" subtitle="Sign in to track orders, message makers and manage your shop.">
    <form onSubmit={submit} className="vx-auth-form" noValidate>
      {error && <div className="vx-error" role="alert">{error.message}</div>}
      <Field label="Email address" id="login-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <div className="vx-field">
        <div className="vx-field-top"><label htmlFor="login-password">Password</label><a href={href('/forgot-password')}>Forgot password?</a></div>
        <div className="vx-password-wrap">
          <input id="login-password" className="vx-input" type={visible ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <button type="button" className="vx-password-toggle" onClick={() => setVisible(!visible)} aria-label={visible ? 'Hide password' : 'Show password'}>{visible ? 'Hide' : 'Show'}</button>
        </div>
      </div>
      {needsMfa && <Field label="Authenticator code" id="login-totp" inputMode="numeric" autoComplete="one-time-code" value={totp} onChange={(e) => setTotp(e.target.value)} required />}
      {captcha.element}
      <button className="vx-button vx-button-primary" type="submit" disabled={busy || captcha.blocking}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
    <p className="vx-auth-switch">New to VoxBooths? <a href={href('/register' + (nextPath(params) ? '?next=' + encodeURIComponent(nextPath(params)!) : ''))}>Create an account</a></p>
    {/* Inline NODE_ENV check so production bundles drop this development-only note entirely. */}
    {process.env.NODE_ENV !== 'production' && config.showDevAccounts && <p className="vx-demo-note">Development: sign in with the synthetic accounts in your local seed credentials file (created by the API seed and kept outside the repository).</p>}
  </AuthLayout>
}

export function RegisterPage({ params }: { params?: Params }) {
  const { register } = useSession()
  const captcha = useCaptcha()
  const [form, setForm] = useState({ fullName: '', email: '', password: '', confirm: '' })
  const [accepted, setAccepted] = useState(false), [error, setError] = useState<FormError>(null), [busy, setBusy] = useState(false)
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }))
  const errs = fieldErrors(error)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (form.password !== form.confirm) return setError({ message: 'Passwords do not match.', details: [{ field: 'confirm', message: 'Passwords do not match' }] })
    if (!accepted) return setError({ message: 'Please accept the Terms and Privacy Policy to continue.' })
    setBusy(true)
    try { await register({ fullName: form.fullName, email: form.email, password: form.password, ...(captcha.token ? { captchaToken: captcha.token } : {}) }); navigate(nextPath(params) || '/account') }
    catch (err: any) { setError(err); captcha.reset() } finally { setBusy(false) }
  }
  return <AuthLayout title="Create your account" subtitle="Shop handmade goods, save favorites and track every order.">
    <form onSubmit={submit} className="vx-auth-form" noValidate>
      {error && <div className="vx-error" role="alert">{error.message}</div>}
      <Field label="Full name" id="reg-name" autoComplete="name" value={form.fullName} onChange={(e) => set('fullName', e.target.value)} error={errs.fullName} required />
      <Field label="Email address" id="reg-email" type="email" autoComplete="email" value={form.email} onChange={(e) => set('email', e.target.value)} error={errs.email} required />
      <Field label="Password" id="reg-password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} error={errs.password} required />
      <small className="vx-hint">At least 8 characters, with a letter and a number.</small>
      <Field label="Confirm password" id="reg-confirm" type="password" autoComplete="new-password" value={form.confirm} onChange={(e) => set('confirm', e.target.value)} error={errs.confirm} required />
      <label className="vx-check"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> <span>I agree to the <a href={href('/help/terms')}>Terms</a> and <a href={href('/help/privacy')}>Privacy Policy</a>.</span></label>
      {captcha.element}
      <button className="vx-button vx-button-primary" type="submit" disabled={busy || captcha.blocking}>{busy ? 'Creating account…' : 'Create account'}</button>
    </form>
    <p className="vx-auth-switch">Already have an account? <a href={href('/login')}>Sign in</a></p>
    <p className="vx-auth-switch">Want to sell? <a href={href('/sell')}>Open your shop instead</a></p>
  </AuthLayout>
}

export function ForgotPasswordPage() {
  const captcha = useCaptcha()
  const [available, setAvailable] = useState<boolean | null>(null)
  const [email, setEmail] = useState(''), [sent, setSent] = useState(false), [error, setError] = useState<FormError>(null), [busy, setBusy] = useState(false)
  const errs = fieldErrors(error)
  useEffect(() => {
    let live = true
    api.auth.passwordResetStatus().then((s: { available?: boolean }) => { if (live) setAvailable(s?.available === true) }).catch(() => { if (live) setAvailable(false) })
    return () => { live = false }
  }, [])
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true)
    try { await api.auth.requestPasswordReset({ email, ...(captcha.token ? { captchaToken: captcha.token } : {}) }); setSent(true) }
    catch (err: any) { if (err.code === 'PASSWORD_RESET_UNAVAILABLE') setAvailable(false); else setError(err); captcha.reset() } finally { setBusy(false) }
  }
  if (available === false) return <AuthLayout title="Reset your password" subtitle="Password reset is temporarily unavailable.">
    <div className="vx-message" role="status">Reset emails cannot be requested right now. Please try again later.</div>
    <button className="vx-button vx-button-primary" type="button" disabled>Reset unavailable</button>
    <p className="vx-auth-switch"><a href={href('/login')}>Back to sign in</a></p>
  </AuthLayout>
  return <AuthLayout title="Reset your password" subtitle="Enter the email you sign in with and we’ll send you a link to choose a new password.">
    {sent ? <div className="vx-message" role="status">If an account exists for {email.trim()}, we sent a reset link to it. The link expires in 1 hour. Check your spam folder if you don’t see it.</div>
      : <form onSubmit={submit} className="vx-auth-form" noValidate>
        {error && <div className="vx-error" role="alert">{error.message}</div>}
        <Field label="Email address" id="forgot-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errs.email} required />
        {captcha.element}
        <button className="vx-button vx-button-primary" type="submit" disabled={busy || available === null || captcha.blocking}>{busy ? 'Sending…' : 'Email me a reset link'}</button>
      </form>}
    <p className="vx-auth-switch"><a href={href('/login')}>Back to sign in</a></p>
  </AuthLayout>
}

export function ResetPasswordPage({ params }: { params?: Params }) {
  const token = params?.get('token') || ''
  const [password, setPassword] = useState(''), [confirm, setConfirm] = useState(''), [done, setDone] = useState(false), [error, setError] = useState<FormError>(null), [busy, setBusy] = useState(false)
  const errs = fieldErrors(error)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (password !== confirm) return setError({ message: 'Passwords do not match.', details: [{ field: 'confirm', message: 'Passwords do not match' }] })
    setBusy(true)
    try { await api.auth.confirmPasswordReset({ token, password }); setDone(true) } catch (err: any) { setError(err) } finally { setBusy(false) }
  }
  return <AuthLayout title="Choose a new password" subtitle="Use at least 8 characters, with a letter and a number.">
    {!token ? <div className="vx-error" role="alert">This link is missing its reset code. Request a new link.</div>
      : done ? <div className="vx-message" role="status">Your password was changed. You can sign in now.</div>
      : <form onSubmit={submit} className="vx-auth-form" noValidate>
        {error && <div className="vx-error" role="alert">{error.message}</div>}
        <Field label="New password" id="reset-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errs.password} required />
        <Field label="Confirm new password" id="reset-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={errs.confirm} required />
        <button className="vx-button vx-button-primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</button>
      </form>}
    <p className="vx-auth-switch"><a href={href(done ? '/login' : '/forgot-password')}>{done ? 'Sign in' : 'Request a new link'}</a></p>
  </AuthLayout>
}
