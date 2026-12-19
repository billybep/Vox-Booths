'use client'
// Live booths and the doorbell (API: apps/api/src/routes/live.ts, migration 0021). Video goes browser ↔ LiveKit directly;
// livekit-client is loaded only when someone presses Watch or Go live, so it never weighs on other pages.
import { useEffect, useRef, useState } from 'react'
import { Bell, BellRing, Radio, Video, X } from 'lucide-react'
import { api } from '../api'
import { useSession } from '../state/session'
import { navigate } from '../lib/router'
import { PUSH_STATE_TEXT, usePush } from './push'
import { useT } from '../i18n'

export interface LiveSession { id: string; title: string; startedAt: string }
const POLL_MS = 30_000

/** Whether a booth is live, re-checked every 30 seconds while the page is open. */
export function useBoothLive(shopSlug: string) {
  const [state, setState] = useState<{ enabled: boolean; live: LiveSession | null }>({ enabled: false, live: null })
  useEffect(() => {
    let alive = true
    const load = () => api.live.booth(shopSlug).then((s: any) => { if (alive) setState({ enabled: !!s?.enabled, live: s?.live ?? null }) }).catch(() => {})
    load()
    const t = setInterval(load, POLL_MS)
    return () => { alive = false; clearInterval(t) }
  }, [shopSlug])
  return state
}

export function LiveBadge({ className = '' }: { className?: string }) {
  const t = useT()
  return <span data-live-badge className={'inline-flex items-center gap-1.5 rounded-full bg-danger px-2.5 py-1 text-[11px] font-bold uppercase tracking-[.08em] text-white ' + className}>
    <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-white" />{t('live.badge')}</span>
}

/** Watch a live booth. Subscribe-only: the viewer never sends camera or microphone. */
export function LiveViewer({ shopSlug, shopName, session }: { shopSlug: string; shopName: string; session: LiveSession }) {
  const video = useRef<HTMLVideoElement>(null), audio = useRef<HTMLAudioElement>(null)
  const roomRef = useRef<any>(null)
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'watching' | 'waiting' | 'error'>('idle')
  const [message, setMessage] = useState('')
  useEffect(() => () => { roomRef.current?.disconnect?.() }, [])

  const watch = async () => {
    setPhase('connecting'); setMessage('')
    try {
      const grant = await api.live.watch(shopSlug)
      const { Room, RoomEvent, Track } = await import('livekit-client')
      const room = new Room({ adaptiveStream: true, dynacast: true })
      roomRef.current = room
      const attach = (track: any) => {
        if (track.kind === Track.Kind.Video && video.current) { track.attach(video.current); setPhase('watching') }
        if (track.kind === Track.Kind.Audio && audio.current) track.attach(audio.current)
      }
      room.on(RoomEvent.TrackSubscribed, attach)
      room.on(RoomEvent.TrackUnsubscribed, (track: any) => { track.detach(); if (track.kind === Track.Kind.Video) setPhase('waiting') })
      room.on(RoomEvent.Disconnected, () => setPhase((p) => (p === 'error' ? p : 'idle')))
      await room.connect(grant.url, grant.token)
      await room.startAudio().catch(() => {})
      room.remoteParticipants.forEach((p: any) => p.trackPublications.forEach((pub: any) => pub.track && attach(pub.track)))
      setPhase((p) => (p === 'watching' ? p : 'waiting'))
    } catch (e: any) {
      roomRef.current?.disconnect?.()
      setPhase('error')
      setMessage(e?.code === 'NOT_LIVE' ? `${shopName} just ended the live booth.` : 'The live video could not start. Please try again.')
    }
  }
  const stop = () => { roomRef.current?.disconnect?.(); roomRef.current = null; setPhase('idle') }

  return <section data-live-viewer aria-label={`${shopName} live`} className="overflow-hidden rounded-2xl border border-line bg-ink text-white">
    <div className="relative aspect-video bg-black">
      <video ref={video} playsInline autoPlay muted={false} className={'size-full object-contain ' + (phase === 'watching' ? '' : 'hidden')} />
      <audio ref={audio} autoPlay />
      {phase !== 'watching' && <div className="absolute inset-0 grid place-items-center p-6 text-center">
        <div className="flex flex-col items-center gap-3">
          <LiveBadge />
          <p className="m-0 font-display text-[22px] leading-tight">{session.title || `${shopName} is live now`}</p>
          {phase === 'idle' || phase === 'error'
            ? <button type="button" className="vbx-btn min-h-12" onClick={watch}><Video size={17} aria-hidden="true" /> Watch live</button>
            : <p className="m-0 text-sm text-white/80" role="status">{phase === 'connecting' ? 'Connecting…' : 'Waiting for the maker’s camera…'}</p>}
          {message && <p role="alert" className="m-0 text-sm text-white/90">{message}</p>}
        </div>
      </div>}
      {phase === 'watching' && <div className="absolute left-3 top-3 flex items-center gap-2"><LiveBadge /></div>}
      {(phase === 'watching' || phase === 'waiting') && <button type="button" onClick={stop} className="btn-reset absolute right-3 top-3 grid size-10 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"><X size={18} aria-hidden="true" /><span className="sr-only">Stop watching</span></button>}
    </div>
  </section>
}

/** Ring the doorbell: the maker gets a notification. Signed-out visitors sign in first and come back here. */
export function DoorbellButton({ shopSlug, shopName, className = '', onNote }: { shopSlug: string; shopName: string; className?: string; onNote: (note: string) => void }) {
  const { user } = useSession()
  const [busy, setBusy] = useState(false), [rung, setRung] = useState(false)
  const ring = async () => {
    if (!user) return navigate('/login?next=' + encodeURIComponent(window.location.pathname))
    setBusy(true); onNote('')
    try {
      const r = await api.live.ring(shopSlug)
      setRung(true)
      onNote(r?.notified ? `${shopName} got your ring. Follow them to hear when they go live.` : `Your ring is saved. ${shopName} will see it next time they open My Shop Dashboard.`)
    } catch (e: any) {
      if (e?.code === 'RATE_LIMITED') { setRung(true); onNote(e.message) }
      else onNote(e?.code === 'FEATURE_UNAVAILABLE' ? 'The doorbell is coming soon.' : e?.code === 'OWN_SHOP' ? 'This is your own booth.' : 'The doorbell didn’t ring. Please try again.')
    } finally { setBusy(false) }
  }
  return <button type="button" onClick={ring} disabled={busy || rung} data-doorbell className={'vbx-btn-outline min-h-12 ' + className}>
    {rung ? <BellRing size={17} aria-hidden="true" /> : <Bell size={17} aria-hidden="true" />}{rung ? 'Doorbell rung' : 'Ring the doorbell'}
  </button>
}

/** Turn notifications on or off for this device. */
export function NotificationsPanel({ intro }: { intro: string }) {
  const { user } = useSession()
  const push = usePush(!!user)
  const [testNote, setTestNote] = useState('')
  const sendTest = async () => { setTestNote(''); try { const r = await api.push.test(); setTestNote(r.sent ? 'Test sent. It should appear in a moment.' : 'No device got it. Turn notifications off and on again.') } catch { setTestNote('The test could not be sent.') } }
  return <div data-notifications={push.state} className="flex flex-col gap-3">
    <p className="m-0 text-sm text-ink-soft">{intro}</p>
    <p className="m-0 flex items-center gap-2 text-sm font-semibold text-ink"><Radio size={16} aria-hidden="true" />{PUSH_STATE_TEXT[push.state]}</p>
    <div className="flex flex-wrap gap-2">
      {push.state === 'off' && <button type="button" className="vbx-btn min-h-11" disabled={push.busy} onClick={push.enable}>Turn on notifications</button>}
      {push.state === 'on' && <><button type="button" className="vbx-btn-outline min-h-11" disabled={push.busy} onClick={push.disable}>Turn off</button>
        <button type="button" className="vbx-btn-outline min-h-11" onClick={sendTest}>Send a test</button></>}
    </div>
    {(push.error || testNote) && <p role="status" className="m-0 text-sm text-ink-soft">{push.error || testNote}</p>}
  </div>
}

/** Homepage row: booths streaming video right now. Hidden when none are (or live booths are off). */
export function LiveNowRow() {
  const t = useT()
  const [booths, setBooths] = useState<{ shop: any; session: LiveSession }[]>([])
  useEffect(() => {
    let alive = true
    const load = () => api.live.now().then((r: any) => { if (alive) setBooths(r?.enabled ? r.booths || [] : []) }).catch(() => {})
    load()
    const t = setInterval(load, POLL_MS)
    return () => { alive = false; clearInterval(t) }
  }, [])
  if (!booths.length) return null
  return <section aria-labelledby="live-now-title" data-live-now className="mx-auto max-w-[1240px] px-4 pb-2 pt-[26px] md:px-6 md:pt-10">
    <h2 id="live-now-title" className="m-0 mb-3 flex items-center gap-2 font-display text-[26px] font-normal leading-tight text-navy md:text-[30px]"><LiveBadge />{t('live.atBooths')}</h2>
    <ul className="scroll-row m-0 flex list-none gap-3 p-0">
      {booths.map(({ shop, session }) => <li key={shop.slug} className="w-[260px] shrink-0">
        <a href={`/shop/${encodeURIComponent(shop.slug)}#live`} className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 text-ink no-underline hover:border-vb-blue">
          {shop.logo ? <img src={shop.logo} alt="" width={48} height={48} className="size-12 shrink-0 rounded-full object-cover" />
            : <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-full bg-canvas font-semibold text-vb-blue">{String(shop.name || '?').slice(0, 1)}</span>}
          <span className="min-w-0"><b className="block truncate" dir="auto">{shop.name}</b><span className="block truncate text-[13px] text-muted" dir="auto">{session.title || t('live.sayHi')}</span></span>
        </a>
      </li>)}
    </ul>
  </section>
}
