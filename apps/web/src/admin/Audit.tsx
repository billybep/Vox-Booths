'use client'
// Marketplace Admin › Audit log (audit:read). Reads GET /api/admin/audit: the newest 500 entries as { id, at, actor, action }.
// Entries are read-only. The activity type and affected item are read from the action text the API writes, for display only.
import { Fragment, useState, type ComponentType } from 'react'
import { ChevronRight, ClipboardCheck, DollarSign, Flag, KeyRound, Package, ScrollText, Settings2, Store, Users } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { Async } from '../components/ui'
import { formatDate } from '../lib/format'
import { PageHeader, Panel, inputClass } from '../seller/ui'
import { RequirePermission, SearchField, SidePanel } from './ui'

type Kind = 'sellers' | 'listings' | 'orders' | 'money' | 'reports' | 'people' | 'settings' | 'signin' | 'other'
const KINDS: Record<Kind, { label: string; icon: ComponentType<any> }> = {
  sellers: { label: 'Sellers & shops', icon: Store }, listings: { label: 'Listings', icon: Package }, orders: { label: 'Orders', icon: ClipboardCheck },
  money: { label: 'Refunds & payouts', icon: DollarSign }, reports: { label: 'Reports & reviews', icon: Flag }, people: { label: 'Users & staff', icon: Users },
  settings: { label: 'Settings & categories', icon: Settings2 }, signin: { label: 'Staff sign-ins', icon: KeyRound }, other: { label: 'Other', icon: ScrollText },
}
const SETTING_LABEL: Record<string, string> = { platformFeeRate: 'platform fee', foundingQuota: 'Founding Makers quota', homeBanner: 'home banner', featuredProductIds: 'featured products', featuredShopIds: 'featured shops', fallbackTaxRates: 'fallback tax rates', payoutHold: 'new-seller payout hold', featuredSchedule: 'scheduled features' }
const RANGES: [string, string, number][] = [['all', 'All dates', 0], ['1', 'Last 24 hours', 1], ['7', 'Last 7 days', 7], ['30', 'Last 30 days', 30]]
const PAGE = 100

/** Reads the activity type and affected item from the action text written by the API (routes/*.ts audit calls). */
function describe(a: string): { kind: Kind; entity: string } {
  const rules: [RegExp, Kind, (m: RegExpMatchArray) => string][] = [
    [/^Refund \S+ on (\S+?):/, 'money', (m) => `Shop order ${m[1]}`],
    [/^Payout \S+ for (\S+) /, 'money', (m) => `Shop order ${m[1]}`],
    [/^Order (\S+) (placed|paid)/, 'orders', (m) => `Order ${m[1]}`],
    [/^Order (\S+) → /, 'orders', (m) => `Shop order ${m[1]}`],
    [/^Product (?:created|updated|deleted): (.+)$/, 'listings', (m) => m[1]],
    [/^Product (.+?) → /, 'listings', (m) => m[1]],
    [/^Seller application: (.+)$/, 'sellers', (m) => m[1]],
    [/^Seller (.+?) → /, 'sellers', (m) => m[1]],
    [/^Shop (.+) featured=/, 'sellers', (m) => m[1]],
    [/^(?:Shop profile updated|Verification submitted): (.+)$/, 'sellers', (m) => m[1]],
    [/^(?:Shipping settings updated|Payout account marked active)/, 'sellers', () => ''],
    [/^Report (\S+) \((.*)\) → /, 'reports', (m) => `${m[2]} (${m[1]})`],
    [/^Review (\S+) → /, 'reports', (m) => `Review ${m[1]}`],
    [/^User (\S+?):/, 'people', (m) => m[1]],
    [/^Staff added: (\S+)/, 'people', (m) => m[1]],
    [/^Staff sign-in$/, 'signin', () => ''],
    [/^Category (?:added|updated): (.+)$/, 'settings', (m) => `Category ${m[1]}`],
    [/^Settings updated: (.*)$/, 'settings', (m) => m[1].split(', ').map((k) => SETTING_LABEL[k] || k).join(', ')],
  ]
  for (const [re, kind, entity] of rules) { const m = a.match(re); if (m) return { kind, entity: entity(m) } }
  return { kind: 'other', entity: '' }
}
const actorLabel = (actor: string) => actor === 'system' ? 'System' : actor === 'stripe' ? 'Stripe webhook' : actor
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
const day = (iso: string) => formatDate(iso, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })

export function AdminAudit() {
  return <RequirePermission perm="audit:read" section="Audit log"><AuditPage /></RequirePermission>
}

function AuditPage() {
  const res = useResource<any[]>(() => api.admin.audit(), [])
  const [q, setQ] = useState(''), [kind, setKind] = useState(''), [range, setRange] = useState('all'), [limit, setLimit] = useState(PAGE)
  const [openId, setOpenId] = useState<string | null>(null)
  const reset = (fn: (v: string) => void) => (v: string) => { fn(v); setLimit(PAGE) }
  return <div className="flex flex-col gap-5">
    <PageHeader overline="Marketplace Admin" title="Audit log" description="A read-only record of sensitive actions: approvals, moderation, refunds, payouts, settings and staff access. Entries can’t be edited or deleted." />
    <Async resource={res} skeleton="list">{(raw) => {
      const list = raw.map((a) => ({ ...a, ...describe(a.action) }))
      const days = RANGES.find(([k]) => k === range)![2]
      const since = days ? Date.now() - days * 864e5 : 0
      const needle = q.trim().toLowerCase()
      const shown = list.filter((a) => !kind || a.kind === kind).filter((a) => !since || new Date(a.at).getTime() >= since)
        .filter((a) => !needle || [a.action, a.actor, a.entity].join(' ').toLowerCase().includes(needle))
      const page = shown.slice(0, limit)
      const groups: [string, any[]][] = []
      for (const a of page) { const d = day(a.at); const g = groups[groups.length - 1]; if (g && g[0] === d) g[1].push(a); else groups.push([d, [a]]) }
      const open = list.find((a) => a.id === openId)
      return <>
        <Panel>
          <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_200px_170px]">
            <SearchField label="Search the audit log" value={q} onChange={reset(setQ)} placeholder="Search action, person or item" />
            <select value={kind} onChange={(e) => reset(setKind)(e.target.value)} aria-label="Filter by activity type" className={inputClass.replace('h-12', 'h-11')}>
              <option value="">All activity</option>{(Object.keys(KINDS) as Kind[]).map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}
            </select>
            <select value={range} onChange={(e) => reset(setRange)(e.target.value)} aria-label="Filter by date" className={inputClass.replace('h-12', 'h-11')}>
              {RANGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <p aria-live="polite" className="m-0 mt-3 text-sm text-muted">{shown.length} of {list.length} entries{list.length >= 500 ? ' (newest 500 kept on this page)' : ''}</p>
          {shown.length === 0 ? <p className="m-0 mt-3 rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">{list.length ? 'No entries match these filters.' : 'No activity recorded yet.'}</p> : <>
            <div className="mt-2 hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">Audit log entries, newest first</caption>
                <thead><tr className="border-b border-line text-xs uppercase tracking-[.06em] text-muted">
                  <th scope="col" className="w-20 py-2 pr-3 font-semibold">Time</th><th scope="col" className="py-2 pr-3 font-semibold">Activity</th>
                  <th scope="col" className="py-2 pr-3 font-semibold max-lg:hidden">Affected</th><th scope="col" className="py-2 pr-3 font-semibold">By</th><th scope="col" className="w-12 py-2"><span className="sr-only">Details</span></th>
                </tr></thead>
                <tbody>{groups.map(([d, rows]) => <Fragment key={d}>
                  <tr><th scope="rowgroup" colSpan={5} className="bg-canvas px-3 py-1.5 text-xs font-bold text-ink-soft">{d}</th></tr>
                  {rows.map((a) => { const K = KINDS[a.kind as Kind]; return <tr key={a.id} className="border-b border-line align-top last:border-0">
                    <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums text-muted">{time(a.at)}</td>
                    <td className="py-2.5 pr-3"><span className="flex gap-2"><K.icon size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" /><span className="min-w-0 break-words text-ink">{a.action}<small className="block text-xs text-muted">{K.label}</small></span></span></td>
                    <td className="py-2.5 pr-3 text-ink-soft max-lg:hidden"><span className="break-words">{a.entity || '—'}</span></td>
                    <td className="py-2.5 pr-3"><span title={a.actor} className="block max-w-[15rem] truncate text-ink-soft">{actorLabel(a.actor)}</span></td>
                    <td className="py-1.5 text-right"><button type="button" onClick={() => setOpenId(a.id)} className="btn-reset grid size-10 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-vb-link"><ChevronRight size={17} aria-hidden="true" /><span className="sr-only">Details for entry {a.id}</span></button></td>
                  </tr> })}
                </Fragment>)}</tbody>
              </table>
            </div>
            <div className="mt-2 flex flex-col gap-3 md:hidden">
              {groups.map(([d, rows]) => <section key={d} aria-label={d}>
                <h2 className="m-0 mb-1.5 font-sans text-xs font-bold tracking-normal text-ink-soft">{d}</h2>
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {rows.map((a) => { const K = KINDS[a.kind as Kind]; return <li key={a.id}>
                    <button type="button" onClick={() => setOpenId(a.id)} className="btn-reset flex w-full items-start gap-3 rounded-xl border border-line bg-surface p-3 text-left text-sm hover:border-vb-blue">
                      <K.icon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-vb-blue-text" />
                      <span className="min-w-0 flex-1"><span className="block break-words text-ink">{a.action}</span><small className="block break-all text-xs text-muted">{time(a.at)} · {actorLabel(a.actor)}</small></span>
                      <ChevronRight size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
                    </button>
                  </li> })}
                </ul>
              </section>)}
            </div>
            {shown.length > limit && <div className="mt-4 flex justify-center"><button type="button" className="vbx-btn-outline" onClick={() => setLimit((n) => n + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</button></div>}
          </>}
        </Panel>
        {open && <SidePanel title="Audit entry" subtitle={`#${open.id}`} onClose={() => setOpenId(null)}>
          <dl className="m-0 grid gap-4 text-sm">
            {([['Activity', KINDS[open.kind as Kind].label], ['What happened', open.action], ['Affected', open.entity || 'Not recorded separately'], ['By', actorLabel(open.actor)],
              ['When', new Date(open.at).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'long' })]] as [string, string][]).map(([k, v]) => <div key={k}>
              <dt className="text-xs font-bold uppercase tracking-[.08em] text-muted">{k}</dt><dd className="m-0 mt-1 break-words text-ink">{v}</dd>
            </div>)}
          </dl>
          <p className="m-0 mt-5 rounded-xl bg-canvas px-3 py-2.5 text-xs text-muted">Audit entries are written by the API when the action happens and can’t be changed from Marketplace Admin.</p>
        </SidePanel>}
      </>
    }}</Async>
  </div>
}
