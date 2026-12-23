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
import { useLocale, useT } from '../i18n'
import { apiText } from '../i18n/apiText'

/** An error message in the reader's language when it is a known API message. */
function ErrorLine({ error }: { error: { message: string } }) {
  return <div className="vx-error" role="alert">{apiText(useLocale(), error.message)}</div>
}

type Params = URLSearchParams | null | undefined
type FormError = { message: string; code?: string; details?: { field?: string; message: string }[] } | null

function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  const t = useT()
  return <main className="vx-auth-page" id="main">
    <div className="vx-auth-shell">
      <aside className="vx-auth-aside">
        {/* The site logo (same component as the header), on a white plate: its wordmark is dark navy. */}
        <div className="vx-auth-brand"><Brand /></div>
        <div className="vx-auth-aside-content">
          <span className="vx-eyebrow">{t('auth.eyebrow')}</span>
          {/* The form's title is the page's h1: phones hide this panel, and the page still needs one. */}
          <h2>{t('auth.asideTitle')}</h2>
          <p>{t('auth.asideBody')}</p>
        </div>
        <span className="vx-auth-caption">{t('auth.caption')}</span>
      </aside>
      <section className="vx-auth-content">
        {/* Phones hide the brand panel, so the logo moves above the form there. */}
        <div className="vx-auth-mobile-brand"><Brand /></div>
        <a href={href('/')} className="vx-back-link"><span className="inline-block rtl:-scale-x-100">←</span> {t('auth.back')}</a>
        <div className="vx-auth-form-wrap">
          <div className="vx-auth-heading"><span className="vx-eyebrow">{t('auth.account')}</span><h1>{title}</h1><p>{subtitle}</p></div>
          {children}
        </div>
      </section>
    </div>
  </main>
}

function Field({ label, id, error: raw, ...props }: { label: string; id: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const error = apiText(useLocale(), raw)
  return <div className="vx-field"><label htmlFor={id}>{label}</label><input id={id} className="vx-input" aria-invalid={!!error} aria-describedby={error ? id + '-err' : undefined} {...props} />{error && <small className="vx-error-inline" id={id + '-err'}>{error}</small>}</div>
}

const nextPath = safeNextPath

export function LoginPage({ params }: { params?: Params }) {
  const t = useT()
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
  return <AuthLayout title={t('auth.welcome')} subtitle={t('auth.welcomeBody')}>
    <form onSubmit={submit} className="vx-auth-form" noValidate>
      {error && <ErrorLine error={error} />}
      <Field label={t('auth.email')} id="login-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <div className="vx-field">
        <div className="vx-field-top"><label htmlFor="login-password">{t('auth.password')}</label><a href={href('/forgot-password')}>{t('auth.forgot')}</a></div>
        <div className="vx-password-wrap">
          <input id="login-password" className="vx-input" type={visible ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <button type="button" className="vx-password-toggle" onClick={() => setVisible(!visible)} aria-label={t(visible ? 'auth.hidePassword' : 'auth.showPassword')}>{t(visible ? 'auth.hide' : 'auth.show')}</button>
        </div>
      </div>
      {needsMfa && <Field label={t('auth.code')} id="login-totp" inputMode="numeric" autoComplete="one-time-code" value={totp} onChange={(e) => setTotp(e.target.value)} required />}
      {captcha.element}
      <button className="vx-button vx-button-primary" type="submit" disabled={busy || captcha.blocking}>{busy ? t('auth.signingIn') : t('auth.signIn')}</button>
    </form>
    <p className="vx-auth-switch">{t.rich('auth.new', { link: <a href={href('/register' + (nextPath(params) ? '?next=' + encodeURIComponent(nextPath(params)!) : ''))}>{t('auth.create')}</a> })}</p>
    {/* Inline NODE_ENV check so production bundles drop this development-only note entirely. */}
    {process.env.NODE_ENV !== 'production' && config.showDevAccounts && <p className="vx-demo-note">Development: sign in with the synthetic accounts in your local seed credentials file (created by the API seed and kept outside the repository).</p>}
  </AuthLayout>
}

export function RegisterPage({ params }: { params?: Params }) {
  const t = useT()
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
  return <AuthLayout title={t('auth.createTitle')} subtitle={t('auth.createBody')}>
    <form onSubmit={submit} className="vx-auth-form" noValidate>
      {error && <ErrorLine error={error} />}
      <Field label={t('auth.fullName')} id="reg-name" autoComplete="name" value={form.fullName} onChange={(e) => set('fullName', e.target.value)} error={errs.fullName} required />
      <Field label={t('auth.email')} id="reg-email" type="email" autoComplete="email" value={form.email} onChange={(e) => set('email', e.target.value)} error={errs.email} required />
      <Field label={t('auth.password')} id="reg-password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} error={errs.password} required />
      <small className="vx-hint">{t('auth.hint')}</small>
      <Field label={t('auth.confirm')} id="reg-confirm" type="password" autoComplete="new-password" value={form.confirm} onChange={(e) => set('confirm', e.target.value)} error={errs.confirm} required />
      <label className="vx-check"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> <span>{t.rich('auth.agree', { terms: <a href={href('/help/terms')}>{t('auth.terms')}</a>, privacy: <a href={href('/help/privacy')}>{t('auth.privacy')}</a> })}</span></label>
      {captcha.element}
      <button className="vx-button vx-button-primary" type="submit" disabled={busy || captcha.blocking}>{busy ? t('auth.creating') : t('auth.createBtn')}</button>
    </form>
    <p className="vx-auth-switch">{t.rich('auth.have', { link: <a href={href('/login')}>{t('auth.signIn')}</a> })}</p>
    <p className="vx-auth-switch">{t.rich('auth.wantSell', { link: <a href={href('/sell')}>{t('auth.openInstead')}</a> })}</p>
  </AuthLayout>
}

export function ForgotPasswordPage() {
  const t = useT()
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
  if (available === false) return <AuthLayout title={t('auth.resetTitle')} subtitle={t('auth.resetOff')}>
    <div className="vx-message" role="status">{t('auth.resetOffBody')}</div>
    <button className="vx-button vx-button-primary" type="button" disabled>{t('auth.resetOffBtn')}</button>
    <p className="vx-auth-switch"><a href={href('/login')}>{t('auth.backSignIn')}</a></p>
  </AuthLayout>
  return <AuthLayout title={t('auth.resetTitle')} subtitle={t('auth.resetBody')}>
    {sent ? <div className="vx-message" role="status">{t.rich('auth.sent', { email: <bdi>{email.trim()}</bdi> })}</div>
      : <form onSubmit={submit} className="vx-auth-form" noValidate>
        {error && <ErrorLine error={error} />}
        <Field label={t('auth.email')} id="forgot-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errs.email} required />
        {captcha.element}
        <button className="vx-button vx-button-primary" type="submit" disabled={busy || available === null || captcha.blocking}>{busy ? t('auth.sending') : t('auth.emailMe')}</button>
      </form>}
    <p className="vx-auth-switch"><a href={href('/login')}>{t('auth.backSignIn')}</a></p>
  </AuthLayout>
}

export function ResetPasswordPage({ params }: { params?: Params }) {
  const t = useT()
  const token = params?.get('token') || ''
  const [password, setPassword] = useState(''), [confirm, setConfirm] = useState(''), [done, setDone] = useState(false), [error, setError] = useState<FormError>(null), [busy, setBusy] = useState(false)
  const errs = fieldErrors(error)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (password !== confirm) return setError({ message: 'Passwords do not match.', details: [{ field: 'confirm', message: 'Passwords do not match' }] })
    setBusy(true)
    try { await api.auth.confirmPasswordReset({ token, password }); setDone(true) } catch (err: any) { setError(err) } finally { setBusy(false) }
  }
  return <AuthLayout title={t('auth.newTitle')} subtitle={t('auth.newBody')}>
    {!token ? <div className="vx-error" role="alert">{t('auth.missing')}</div>
      : done ? <div className="vx-message" role="status">{t('auth.changed')}</div>
      : <form onSubmit={submit} className="vx-auth-form" noValidate>
        {error && <ErrorLine error={error} />}
        <Field label={t('auth.newPassword')} id="reset-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errs.password} required />
        <Field label={t('auth.confirmNew')} id="reset-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={errs.confirm} required />
        <button className="vx-button vx-button-primary" type="submit" disabled={busy}>{busy ? t('auth.saving') : t('auth.save')}</button>
      </form>}
    <p className="vx-auth-switch"><a href={href(done ? '/login' : '/forgot-password')}>{t(done ? 'auth.signIn' : 'auth.requestNew')}</a></p>
  </AuthLayout>
}
