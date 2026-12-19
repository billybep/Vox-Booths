'use client'
// Follow a maker and Bazaar Day reminders (API: apps/api/src/routes/follows.ts, migration 0018).
// Both buttons work for any signed-in member; a signed-out visitor is sent to sign in and comes back to this page.
import { useEffect, useState } from 'react'
import { Bell, BellRing, Check, UserPlus } from 'lucide-react'
import { api } from '../api'
import { useSession } from '../state/session'
import { navigate } from '../lib/router'
import { config } from '../config'
import { useT, type Translate } from '../i18n'

const signInHere = () => navigate('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search))
const unavailable = (e: any, t?: Translate) => (e?.code === 'FEATURE_UNAVAILABLE' ? (t ? t('follow.soon') : 'Following and reminders are coming soon.') : e?.message || (t ? t('common.tryAgain') : 'Something went wrong. Please try again.'))
const count = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'follower' : 'followers'}`

/** Follow state for one shop, read after the session is known. A failed read leaves `state` null (the count is hidden). */
export function useFollow(shopSlug: string, shopName: string) {
  const { user, ready } = useSession()
  const [state, setState] = useState<{ following: boolean; followers: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!ready) return
    let live = true
    api.follows.state(shopSlug).then((s: any) => { if (live) setState(s) }).catch(() => { if (live) setState(null) })
    return () => { live = false }
  }, [shopSlug, ready, user?.id])
  const toggle = async () => {
    if (!user) return signInHere()
    setBusy(true); setNote('')
    try {
      const next = state?.following ? await api.follows.unfollow(shopSlug) : await api.follows.follow(shopSlug)
      setState(next)
      setNote(next.following ? `You follow ${shopName}. We’ll show their next Bazaar Day booth under Following.` : `You no longer follow ${shopName}.`)
    } catch (e) { setNote(unavailable(e)) } finally { setBusy(false) }
  }
  return { state, busy, note, toggle, followersLabel: state && state.followers > 0 ? count(state.followers) : null }
}

export function FollowButton({ follow, className = '' }: { follow: ReturnType<typeof useFollow>; className?: string }) {
  const following = !!follow.state?.following
  return <button type="button" onClick={follow.toggle} disabled={follow.busy} aria-pressed={following}
    className={'vbx-btn-outline min-h-12 ' + (following ? 'border-[var(--booth-accent,var(--vb-blue))] text-[var(--booth-accent,var(--vb-blue))] ' : '') + className}>
    {following ? <Check size={17} aria-hidden="true" /> : <UserPlus size={17} aria-hidden="true" />}
    {following ? 'Following' : 'Follow'}
  </button>
}

/** "Remind me" for a published Bazaar Day that has not started. Email reminders go out about 24 hours and 15 minutes before. */
export function RemindMeButton({ day, className = '', onNote }: { day: { id: string; startsAt: string; status?: string }; className?: string; onNote: (note: string) => void }) {
  const t = useT()
  const { user, ready } = useSession()
  const [reminded, setReminded] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!ready || !user) { setReminded(false); return }
    let live = true
    api.reminders.state(day.id).then((s: any) => { if (live) setReminded(!!s?.reminded) }).catch(() => {})
    return () => { live = false }
  }, [day.id, ready, user?.id])
  if (day.status === 'cancelled') return null

  const toggle = async () => {
    if (!user) return signInHere()
    setBusy(true)
    try {
      const next = reminded ? await api.reminders.cancel(day.id) : await api.reminders.remind(day.id)
      setReminded(!!next.reminded)
      onNote(next.reminded ? t('remind.note', { email: user.email }) : t('remind.cancelled'))
    } catch (e) { onNote(unavailable(e, t)) } finally { setBusy(false) }
  }
  return <button type="button" onClick={toggle} disabled={busy} aria-pressed={reminded} className={className}>
    {reminded ? <BellRing size={17} aria-hidden="true" /> : <Bell size={17} aria-hidden="true" />}
    {t(reminded ? 'remind.set' : 'remind.me')}
  </button>
}

/** The API's calendar file for a Bazaar Day (by default same origin: the web app proxies /api/*). */
export const calendarHref = (idOrSlug: string) => `${config.apiUrl}/api/bazaar-days/${encodeURIComponent(idOrSlug)}/calendar.ics`
