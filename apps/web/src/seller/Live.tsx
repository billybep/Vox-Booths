'use client'
// My Shop Dashboard › Live booth (migration 0021; API: apps/api/src/routes/live.ts). The seller goes live with camera and
// microphone through LiveKit; buyers watch on the booth page. While live, this page sends a heartbeat every 30 seconds;
// if the page closes, the booth stops showing as live within about 90 seconds without any other step.
// Followers with notifications on get "live now" once per session. Doorbell rings from buyers are listed here.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { BellRing, Mic, MicOff, Radio, Video, VideoOff } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { LiveBadge, NotificationsPanel } from '../features/live'
import { Field, PageHeader, Panel, inputClass } from './ui'

type Mine = { enabled: boolean; canGoLive: boolean; pushEnabled: boolean; devices: number; session: { id: string; title: string; startedAt: string } | null; rings: { at: string; firstName: string }[] }
const HEARTBEAT_MS = 30_000
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function SellerLive() {
  const res = useResource<Mine>(() => api.live.mine(), [])
  return <div className="flex flex-col gap-5">
    <PageHeader title="Live booth" description="Go live from your phone or computer so buyers can see you at work and ask questions. Your followers get a notification when you start." />
    <Async resource={res} skeleton="list" errorTitle="Live booth couldn’t load">{(d) => <LiveStudio initial={d} onChange={() => { res.reload() }} />}</Async>
  </div>
}

function LiveStudio({ initial, onChange }: { initial: Mine; onChange: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const roomRef = useRef<any>(null)
  const [title, setTitle] = useState(initial.session?.title ?? '')
  const [live, setLive] = useState(false), [busy, setBusy] = useState(false)
  const [error, setError] = useState<any>(null), [note, setNote] = useState('')
  const [cam, setCam] = useState(true), [mic, setMic] = useState(true)
  const errs = fieldErrors(error)

  // Heartbeat while live; the API ends the session itself if heartbeats stop.
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => { api.live.heartbeat().catch((e: any) => { if (e?.code === 'NOT_LIVE') { stopLocal(); setNote('Your live booth ended because the connection was lost. Go live again to continue.') } }) }, HEARTBEAT_MS)
    return () => clearInterval(t)
  }, [live])
  useEffect(() => () => { roomRef.current?.disconnect?.() }, [])

  const stopLocal = () => { roomRef.current?.disconnect?.(); roomRef.current = null; setLive(false) }

  const goLive = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null); setNote('')
    try {
      const grant = await api.live.start(title.trim())
      const { Room, Track } = await import('livekit-client')
      const room = new Room({ adaptiveStream: true, dynacast: true })
      roomRef.current = room
      await room.connect(grant.url, grant.token)
      await room.localParticipant.enableCameraAndMicrophone()
      const pub = room.localParticipant.getTrackPublication(Track.Source.Camera)
      if (pub?.track && video.current) pub.track.attach(video.current)
      setCam(true); setMic(true); setLive(true)
      setNote('You’re live. Buyers on your booth page can watch now.')
    } catch (err: any) {
      // Without a camera the session was opened but nothing is sent: end it so buyers don't see an empty booth.
      if (roomRef.current) { stopLocal(); await api.live.end().catch(() => {}) }
      setError(err?.name === 'NotAllowedError' ? { message: 'Allow camera and microphone access for VoxBooths in your browser, then try again.' }
        : err?.code === 'LIVE_UNAVAILABLE' || err?.code === 'FEATURE_UNAVAILABLE' ? { message: 'Live booths are coming soon.' } : err)
    } finally { setBusy(false) }
  }
  const end = async () => {
    setBusy(true)
    stopLocal()
    try { await api.live.end(); setNote('Your live booth has ended.'); onChange() } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const toggleCam = async () => { const next = !cam; await roomRef.current?.localParticipant.setCameraEnabled(next); setCam(next) }
  const toggleMic = async () => { const next = !mic; await roomRef.current?.localParticipant.setMicrophoneEnabled(next); setMic(next) }

  return <>
    <Panel title="Your camera">
      {!initial.enabled ? <p data-live-off className="m-0 rounded-xl bg-canvas px-4 py-4 text-sm text-muted">Live booths are coming soon. We’ll let you know when you can go live.</p>
      : !initial.canGoLive ? <p className="m-0 rounded-xl bg-canvas px-4 py-4 text-sm text-muted">You can go live once your shop is approved.</p>
      : <form onSubmit={goLive} noValidate className="flex flex-col gap-4">
        <div className="relative aspect-video overflow-hidden rounded-xl bg-ink">
          <video ref={video} playsInline autoPlay muted className={'size-full object-cover ' + (live && cam ? '' : 'hidden')} />
          {!(live && cam) && <div className="absolute inset-0 grid place-items-center text-center text-sm text-white/80"><span className="flex flex-col items-center gap-2"><Video size={28} aria-hidden="true" />{live ? 'Camera is off' : 'Your camera preview appears here when you go live.'}</span></div>}
          {live && <LiveBadge className="absolute left-3 top-3" />}
        </div>
        {error && !Object.keys(errs).length && <FormAlert error={error} />}
        <Field label="What are you doing?" hint={`Optional. Shown to buyers and in the notification. ${title.length}/120`} error={errs.title}>{({ id, describedBy, invalid }) =>
          <input id={id} value={title} maxLength={120} disabled={live} onChange={(e) => setTitle(e.target.value)} placeholder="Glazing a new batch of mugs" aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass} />}</Field>
        <div className="flex flex-wrap gap-2">
          {!live ? <button type="submit" className="vbx-btn min-h-12" disabled={busy}><Radio size={17} aria-hidden="true" />{busy ? 'Starting…' : 'Go live'}</button>
          : <>
            <button type="button" className="vbx-btn min-h-12 border-danger bg-danger hover:border-danger hover:bg-danger-fill" disabled={busy} onClick={end}>End live booth</button>
            <button type="button" className="vbx-btn-outline min-h-12" onClick={toggleCam} aria-pressed={!cam}>{cam ? <VideoOff size={17} aria-hidden="true" /> : <Video size={17} aria-hidden="true" />}{cam ? 'Camera off' : 'Camera on'}</button>
            <button type="button" className="vbx-btn-outline min-h-12" onClick={toggleMic} aria-pressed={!mic}>{mic ? <MicOff size={17} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}{mic ? 'Mute' : 'Unmute'}</button>
          </>}
        </div>
        <p role="status" className="m-0 text-sm text-ink-soft empty:hidden">{note}</p>
      </form>}
    </Panel>

    <Panel title="Doorbell">
      <p className="m-0 text-sm text-ink-soft">Buyers can ring your booth’s doorbell to ask you to go live. Turn on notifications below to hear it.</p>
      {initial.rings.length ? <ul data-rings className="m-0 mt-3 flex list-none flex-col gap-2 p-0">
        {initial.rings.map((r, i) => <li key={i} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5 text-sm"><BellRing size={16} aria-hidden="true" className="text-vb-blue" /><b className="text-ink">{r.firstName}</b><span className="text-muted">{when(r.at)}</span></li>)}
      </ul> : <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-4 text-sm text-muted">No rings yet.</p>}
    </Panel>

    <Panel title="Notifications on this device">
      <NotificationsPanel intro="Get doorbell rings on this phone or computer, even when VoxBooths isn’t open." />
    </Panel>
  </>
}
