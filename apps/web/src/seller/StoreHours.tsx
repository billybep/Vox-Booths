'use client'
// My Shop Dashboard › Store hours. The weekly schedule of when the maker is at the booth (migration 0017).
// GET/PUT /api/seller/store-hours; the API validates and derives Open now. This page only edits and displays.
// Days off (closures) are whole dates in the shop's time zone; the API drops ones that ended.
import { useRef, useState, type FormEvent } from 'react'
import { CalendarOff, Clock, Plus, Trash2 } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { Async, FormAlert } from '../components/ui'
import { PageHeader, Panel, inputClass } from './ui'

type Slot = { day: number; opens: string; closes: string }
type Closure = { start: string; end: string; note: string }
type Hours = { timeZone: string; weekly: Slot[]; closures?: Closure[]; openNow?: boolean; hoursToday?: string | null; opensNext?: string | null
  closedToday?: { note: string; until: string; backOn: string } | null; nextClosure?: { label: string; note: string } | null }

// Monday first, as sellers plan their week; the API counts Sunday as 0.
const DAYS: [number, string][] = [[1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday'], [0, 'Sunday']]
const ZONES: [string, string][] = [['America/New_York', 'Eastern (ET)'], ['America/Chicago', 'Central (CT)'], ['America/Denver', 'Mountain (MT)'],
  ['America/Phoenix', 'Arizona (MT, no daylight saving)'], ['America/Los_Angeles', 'Pacific (PT)'], ['America/Anchorage', 'Alaska (AKT)'], ['Pacific/Honolulu', 'Hawaii (HT)']]
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)
const timeLabel = (t: string) => { const h = Number(t.slice(0, 2)), m = t.slice(3); return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}` }
const MAX_PER_DAY = 3
const MAX_CLOSURES = 12
/** Today's date as YYYY-MM-DD in a time zone, only to pre-fill new days off (the API decides what has ended). */
const todayIn = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

export function SellerStoreHours() {
  const res = useResource<Hours>(() => api.seller.storeHours(), [])
  return <div className="flex flex-col gap-5">
    <PageHeader title="Store hours"
      description="Set the times you’re at your booth each week. Buyers see “Open now” on your booth and on the homepage during these hours. Your booth still sells around the clock." />
    <Async resource={res} skeleton="list" errorTitle="Store hours couldn’t load">{(d) => <HoursForm initial={d} />}</Async>
  </div>
}

function HoursForm({ initial }: { initial: Hours }) {
  const [timeZone, setTimeZone] = useState(initial.timeZone || 'America/New_York')
  const [slots, setSlots] = useState<Slot[]>(initial.weekly || [])
  const [closures, setClosures] = useState<Closure[]>(initial.closures || [])
  const [state, setState] = useState<{ busy: boolean; error: any; saved: Hours | null }>({ busy: false, error: null, saved: null })
  const formRef = useRef<HTMLFormElement>(null)
  const errs = fieldErrors(state.error)
  const touched = () => setState((s) => (s.saved ? { ...s, saved: null } : s))
  const update = (i: number, patch: Partial<Slot>) => { setSlots((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s))); touched() }
  const remove = (i: number) => { setSlots((all) => all.filter((_, j) => j !== i)); touched() }
  const updateClosure = (i: number, patch: Partial<Closure>) => { setClosures((all) => all.map((c, j) => (j === i ? { ...c, ...patch } : c))); touched() }
  const removeClosure = (i: number) => { setClosures((all) => all.filter((_, j) => j !== i)); touched() }
  const addClosure = () => { const d = todayIn(timeZone); setClosures((all) => [...all, { start: d, end: d, note: '' }]); touched() }
  const add = (day: number) => {
    const last = slots.filter((s) => s.day === day).at(-1)
    const opens = last ? TIMES[Math.min(TIMES.indexOf(last.closes) + 2, 44)]! : '10:00'
    const closes = TIMES[Math.min(TIMES.indexOf(opens) + 8, 47)]!
    setSlots((all) => [...all, { day, opens, closes }]); touched()
  }
  const submit = async (e?: FormEvent) => {
    e?.preventDefault(); setState({ busy: true, error: null, saved: null })
    try {
      const saved = await api.seller.updateStoreHours({ timeZone, weekly: slots, closures })
      setSlots(saved.weekly); setClosures(saved.closures || []); setState({ busy: false, error: null, saved })
    } catch (error) {
      setState({ busy: false, error, saved: null })
      setTimeout(() => (formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') || document.getElementById('hours-alert'))?.focus(), 30)
    }
  }
  const selectClass = inputClass + ' pr-8'
  const status = state.saved ?? initial

  return <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-5 pb-24 lg:pb-0">
    {state.saved && <div role="status" className="rounded-xl bg-success-wash px-4 py-3 text-sm font-semibold text-success">Store hours saved.</div>}
    {state.error && <div id="hours-alert" tabIndex={-1}><FormAlert error={Object.keys(errs).length ? { message: errs.weekly || errs.closures || 'Please fix the highlighted fields.' } : state.error} /></div>}

    <Panel title="Today">
      <p className="m-0 flex items-center gap-2 text-sm text-ink" data-hours-today>{status.closedToday ? <CalendarOff size={16} aria-hidden="true" className="shrink-0 text-warn" /> : <Clock size={16} aria-hidden="true" className="shrink-0 text-vb-blue" />}
        <span>{status.closedToday ? <><b>Closed today</b>{status.closedToday.note ? ` (${status.closedToday.note})` : ''} · back {status.closedToday.backOn}</>
          : status.openNow ? <b>Your booth shows “Open now”.</b> : status.hoursToday ? <>Today: {status.hoursToday}{status.opensNext ? ` · opens ${status.opensNext}` : ''}</> : 'No store hours today.'}</span>
      </p>
      {status.nextClosure && <p className="m-0 mt-2 pl-6 text-sm text-muted">Next days off: {status.nextClosure.label}{status.nextClosure.note ? ` (${status.nextClosure.note})` : ''}</p>}
    </Panel>

    <Panel title="Time zone">
      <label className="block sm:max-w-sm">
        <span className="sr-only">Time zone</span>
        <select className={selectClass} value={timeZone} aria-invalid={!!errs.timeZone || undefined} onChange={(e) => { setTimeZone(e.target.value); touched() }}>
          {ZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      {errs.timeZone && <p className="m-0 mt-2 text-sm text-danger">{errs.timeZone}</p>}
    </Panel>

    <Panel title="Weekly hours">
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {DAYS.map(([day, name]) => {
          const mine = slots.map((s, i) => ({ s, i })).filter(({ s }) => s.day === day)
          return <li key={day} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:gap-4">
            <span className="w-28 shrink-0 pt-3 font-semibold text-ink">{name}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {mine.length === 0 && <span className="pt-3 text-sm text-muted">Closed</span>}
              {mine.map(({ s, i }) => {
                const bad = !!(errs[`weekly.${i}.opens`] || errs[`weekly.${i}.closes`])
                return <div key={i} className="flex flex-wrap items-center gap-2">
                  <label className="min-w-[8.5rem] flex-1 sm:max-w-[10rem]"><span className="sr-only">{name} opens</span>
                    <select className={selectClass} value={s.opens} aria-invalid={bad || undefined} onChange={(e) => update(i, { opens: e.target.value })}>{TIMES.map((t) => <option key={t} value={t}>{timeLabel(t)}</option>)}</select></label>
                  <span aria-hidden="true" className="text-muted">to</span>
                  <label className="min-w-[8.5rem] flex-1 sm:max-w-[10rem]"><span className="sr-only">{name} closes</span>
                    <select className={selectClass} value={s.closes} aria-invalid={bad || undefined} onChange={(e) => update(i, { closes: e.target.value })}>{TIMES.map((t) => <option key={t} value={t}>{timeLabel(t)}</option>)}</select></label>
                  <button type="button" className="btn-reset inline-flex size-11 items-center justify-center rounded-full text-muted hover:text-danger" aria-label={`Remove ${name} ${timeLabel(s.opens)} to ${timeLabel(s.closes)}`} onClick={() => remove(i)}><Trash2 size={18} aria-hidden="true" /></button>
                  {bad && <p className="m-0 w-full text-sm text-danger">{errs[`weekly.${i}.closes`] || errs[`weekly.${i}.opens`]}</p>}
                </div>
              })}
              {mine.length < MAX_PER_DAY && <button type="button" className="btn-reset inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-semibold text-vb-blue" onClick={() => add(day)}>
                <Plus size={16} aria-hidden="true" />{mine.length ? 'Add another time' : `Add hours on ${name}`}</button>}
            </div>
          </li>
        })}
      </ul>
    </Panel>

    <Panel title="Days off">
      <p className="m-0 mb-3 text-sm text-muted">Holidays, craft fairs, a week away: your booth shows “Closed” on these days, whatever your weekly hours say. Shoppers can still order.</p>
      {closures.length === 0 && <p className="m-0 text-sm text-muted">No days off planned.</p>}
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {closures.map((c, i) => {
          const err = (f: string) => errs[`closures.${i}.${f}`]
          const n = i + 1
          return <li key={i} className="flex flex-col gap-2 py-3" data-closure={i}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-[10.5rem_10.5rem_minmax(0,1fr)_auto] sm:items-end">
              <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">First day
                <input type="date" className={inputClass} value={c.start} aria-label={`Days off ${n}: first day`} aria-invalid={!!err('start') || undefined}
                  onChange={(e) => updateClosure(i, { start: e.target.value, end: c.end < e.target.value ? e.target.value : c.end })} /></label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">Last day
                <input type="date" className={inputClass} value={c.end} min={c.start} aria-label={`Days off ${n}: last day`} aria-invalid={!!err('end') || undefined}
                  onChange={(e) => updateClosure(i, { end: e.target.value })} /></label>
              <label className="col-span-2 flex flex-col gap-1 text-xs font-semibold text-ink-soft sm:col-span-1">Note for shoppers (optional)
                <input className={inputClass} value={c.note} maxLength={80} placeholder="e.g. Holiday break" aria-label={`Days off ${n}: note`} aria-invalid={!!err('note') || undefined}
                  onChange={(e) => updateClosure(i, { note: e.target.value })} /></label>
              <button type="button" className="btn-reset col-span-2 inline-flex min-h-11 items-center justify-center gap-1.5 justify-self-start rounded-full px-2 text-sm text-muted hover:text-danger sm:col-span-1 sm:size-11 sm:px-0"
                aria-label={`Remove days off ${n}`} onClick={() => removeClosure(i)}><Trash2 size={18} aria-hidden="true" /><span className="sm:hidden">Remove</span></button>
            </div>
            {(err('start') || err('end') || err('note')) && <p className="m-0 text-sm text-danger">{err('start') || err('end') || err('note')}</p>}
          </li>
        })}
      </ul>
      {closures.length < MAX_CLOSURES && <button type="button" className="btn-reset mt-1 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-vb-blue" onClick={addClosure}>
        <Plus size={16} aria-hidden="true" />Add days off</button>}
      <button className="vbx-btn mt-4 hidden w-full lg:inline-flex" type="submit" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save store hours'}</button>
    </Panel>

    <div className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-3 border-t border-line bg-surface px-4 py-3 lg:hidden">
      <span className="min-w-0 flex-1 truncate text-sm text-muted" aria-hidden="true">{state.saved ? 'Saved' : 'Shown on your booth'}</span>
      <button className="vbx-btn shrink-0" type="submit" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save store hours'}</button>
    </div>
  </form>
}
