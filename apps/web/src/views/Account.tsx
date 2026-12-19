'use client'
import { useState } from 'react'
import { BellRing, Bookmark, CalendarDays, Clock3, MapPin, MessageCircle, Package, Store, UserPlus } from 'lucide-react'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { PageIntro } from '../components/Layout'
import { ProductCard } from '../components/Cards'
import { Async, EMPTY_CTA, EmptyState, ErrorState, FormAlert, LoadingGrid, statusLabel } from '../components/ui'
import { useSaved } from '../state/saved'
import { useSession } from '../state/session'
import { formatCents, formatDate } from '../lib/format'
import { href } from '../lib/router'
import { dayWhen } from '../lib/bazaarDays'
import { NotificationsPanel } from '../features/live'
import { useIntlLocale, useT, type MessageKey } from '../i18n'
import { useStatusLabel } from '../components/ui'

function AccountTabs({ current }: { current: string }) {
  const t = useT()
  const tabs: [string, MessageKey][] = [['/account', 'acct.orders'], ['/account/saved', 'acct.saved'], ['/account/following', 'acct.following'], ['/account/messages', 'acct.messages']]
  return <div className="vb-switcher">{tabs.map(([p, l]) => <a key={p} href={href(p)} className={current === p ? 'chosen' : ''} aria-current={current === p ? 'page' : undefined}>{t(l)}</a>)}</div>
}

export function AccountOrders() {
  const t = useT(), locale = useIntlLocale(), statusText = useStatusLabel()
  const { user } = useSession()
  const res = useResource<any[]>(() => api.orders.list(), [])
  return <div className="vb-container vb-page vb-commerce-page">
    <PageIntro eyebrow={t('acct.eyebrow')} title={t('acct.hi', { name: user!.fullName.split(' ')[0] })} description={user!.email} />
    <AccountTabs current="/account" />
    {user!.role === 'buyer' && <div className="vb-commerce-banner"><Store size={18} /><span>{t.rich('acct.sellBanner', { link: <a href={href('/sell')}>{t('acct.sellLink')}</a> })}</span></div>}
    <Async resource={res} skeleton={{ variant: 'list', count: 3 }}>{(orders) => orders.length ? <div className="vb-commerce-order-list">{orders.map((o: any) => <article className="vb-commerce-card" key={o.id}>
      <div className="vb-commerce-row between"><div><span className="vb-eyebrow">{o.id}</span><h2>{formatDate(o.createdAt, undefined, locale)} · {t.n('unit.shopsPlain', o.vendorOrders.length)}</h2></div><strong>{formatCents(o.totalCents)}</strong></div>
      <div className="vb-commerce-tags">{o.vendorOrders.map((v: any) => <span key={v.id}><bdi>{v.shop.name}</bdi>: {statusText(v.status)}{v.tracking ? ` · ${v.tracking}` : ''}</span>)}</div>
      <a className="vb-text-link" href={href('/orders/' + o.id)}>{t('acct.details')}</a>
    </article>)}</div> : <EmptyState icon={Package} title={t('acct.noOrders')} body={t('acct.noOrdersBody')} cta={EMPTY_CTA.shopAll} />}</Async>
  </div>
}

function SavedItem({ slug }: { slug: string }) {
  const res = useResource<any>(() => api.catalog.product(slug), [slug])
  if (res.loading) return <LoadingGrid count={1} />
  if (res.error) return <ErrorState error={res.error} onRetry={res.reload} />
  return <ProductCard product={res.data.product} />
}
export function AccountSaved() {
  const t = useT()
  const saved = useSaved()
  return <div className="vb-container vb-page">
    <PageIntro eyebrow={t('acct.eyebrow')} title={t('acct.savedTitle')} description={t('acct.savedIntro')} />
    <AccountTabs current="/account/saved" />
    {saved.ids.length ? <div className="vb-product-grid">{saved.ids.map((s: string) => <SavedItem key={s} slug={s} />)}</div>
      : <EmptyState icon={Bookmark} title={t('acct.noSaved')} body={t('acct.noSavedBody')} cta={EMPTY_CTA.shopAll} />}
  </div>
}

export function Threads({ seller = false }: { seller?: boolean }) {
  const tr = useT(), locale = useIntlLocale()
  const res = useResource<any[]>(() => api.messages.threads(), [])
  const [open, setOpen] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [error, setError] = useState<any>(null)
  const send = async (t: any) => {
    setError(null)
    try { const updated = await api.messages.reply(t.id, reply); res.setData((list) => (list || []).map((x: any) => (x.id === t.id ? updated : x))); setReply('') } catch (e) { setError(e) }
  }
  if (res.loading) return <LoadingGrid count={2} />
  if (res.error) return <ErrorState error={res.error} onRetry={res.reload} />
  if (!res.data?.length) return <EmptyState icon={MessageCircle} title={tr('acct.noMessages')} body={tr(seller ? 'acct.noMessagesSeller' : 'acct.noMessagesBuyer')} />
  return <div className="vb-threads">{res.data.map((t: any) => <article key={t.id} className="vb-commerce-card vb-thread">
    <button type="button" className="vb-thread-head" onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
      <b><bdi>{seller ? t.buyerName : t.shopName}</bdi></b><span><bdi>{t.productTitle || tr('acct.general')}</bdi></span><small>{formatDate(t.updatedAt, undefined, locale)}{t.messages.at(-1).from === (seller ? 'buyer' : 'seller') ? tr('acct.newReply') : ''}</small>
    </button>
    {open === t.id && <div className="vb-thread-body">
      {t.messages.map((m: any, i: number) => <p key={i} dir="auto" className={'vb-msg ' + (m.from === (seller ? 'seller' : 'buyer') ? 'mine' : '')}>{m.body}<small>{formatDate(m.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, locale)}</small></p>)}
      <form onSubmit={(e) => { e.preventDefault(); send(t) }} className="vb-thread-reply"><label className="vb-sr-only" htmlFor={'r-' + t.id}>{tr('acct.reply')}</label><textarea id={'r-' + t.id} rows={2} dir="auto" value={reply} onChange={(e) => setReply(e.target.value)} /><button className="vb-button" type="submit">{tr('acct.send')}</button></form>
      {error && <FormAlert error={error} />}
    </div>}
  </article>)}</div>
}

export function AccountMessages() {
  const t = useT()
  return <div className="vb-container vb-page">
    <PageIntro eyebrow={t('acct.eyebrow')} title={t('acct.messages')} description={t('acct.messagesIntro')} />
    <AccountTabs current="/account/messages" />
    <Threads />
  </div>
}

// ---------------- Following and reminders (migration 0018) ----------------

type FollowedShop = { shop: { slug: string; name: string; city: string; state: string; logo: string | null }; openNow: boolean; hoursToday: string | null; opensNext: string | null
  closedToday?: { note: string; backOn: string } | null
  nextBazaarDay: { slug: string; name: string; startsAt: string } | null }
type ReminderDay = { id: string; slug: string; name: string; startsAt: string; endsAt: string; timeZone: string; phase: string }
const dateOnly = (iso: string, locale = 'en-US') => new Date(iso).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' })

export function AccountFollowing() {
  const t = useT(), locale = useIntlLocale()
  const shops = useResource<FollowedShop[]>(() => api.follows.mine(), [])
  const days = useResource<ReminderDay[]>(() => api.reminders.mine(), [])
  const [error, setError] = useState<any>(null)
  const unfollow = async (slug: string) => {
    setError(null)
    try { await api.follows.unfollow(slug); shops.setData((list) => (list || []).filter((f) => f.shop.slug !== slug)) } catch (e) { setError(e) }
  }
  const cancel = async (id: string) => {
    setError(null)
    try { await api.reminders.cancel(id); days.setData((list) => (list || []).filter((d) => d.id !== id)) } catch (e) { setError(e) }
  }
  const row = 'flex flex-wrap items-center gap-3 rounded-[14px] border border-line bg-surface p-3 sm:flex-nowrap'
  const small = 'btn-reset vbx-btn-outline min-h-11 shrink-0 px-4 text-[14px]'
  return <div className="vb-container vb-page">
    <PageIntro eyebrow={t('acct.eyebrow')} title={t('acct.following')} description={t('acct.followingIntro')} />
    <AccountTabs current="/account/following" />
    {error && <FormAlert error={error} />}
    <section aria-labelledby="reminders-title" className="mb-10">
      <h2 id="reminders-title" className="m-0 mb-1 font-display text-[22px] font-normal text-ink">{t('acct.reminders')}</h2>
      <p className="m-0 mb-4 text-[14px] text-muted">{t('acct.remindersNote')}</p>
      <Async resource={days} skeleton={{ variant: 'list', count: 1 }}>{(list) => list.length
        ? <ul className="m-0 grid list-none gap-3 p-0">{list.map((d) => <li key={d.id} className={row}>
          <BellRing size={20} aria-hidden="true" className="shrink-0 text-vb-blue" />
          <a href={href('/bazaar-days/' + encodeURIComponent(d.slug))} className="min-w-0 flex-1 text-ink no-underline hover:underline">
            <span className="block font-semibold" dir="auto">{d.name}</span><span className="block text-[14px] text-muted">{dayWhen(d, locale)}</span>
          </a>
          {d.phase === 'upcoming' && <button type="button" className={small} onClick={() => cancel(d.id)}>{t('acct.cancelReminder')}</button>}
        </li>)}</ul>
        : <p className="m-0 flex items-center gap-2 text-[15px] text-muted"><CalendarDays size={18} aria-hidden="true" />{t('acct.noReminders')} <a className="font-semibold text-vb-blue" href={href('/bazaar-days')}>{t('acct.seeDays')}</a></p>}</Async>
    </section>
    <section aria-labelledby="live-alerts-title" className="mb-10">
      <h2 id="live-alerts-title" className="m-0 mb-1 font-display text-[22px] font-normal text-ink">{t('acct.liveAlerts')}</h2>
      <NotificationsPanel intro={t('acct.liveIntro')} />
    </section>
    <section aria-labelledby="following-title">
      <h2 id="following-title" className="m-0 mb-4 font-display text-[22px] font-normal text-ink">{t('acct.makersYouFollow')}</h2>
      <Async resource={shops} skeleton={{ variant: 'list', count: 2 }}>{(list) => list.length
        ? <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2">{list.map((f) => <li key={f.shop.slug} className={row}>
          {f.shop.logo
            ? <img src={f.shop.logo} alt="" width={48} height={48} className="size-12 shrink-0 rounded-full object-cover" />
            : <span aria-hidden="true" className="flex size-12 shrink-0 items-center justify-center rounded-full bg-canvas font-semibold text-vb-blue">{f.shop.name.slice(0, 1)}</span>}
          <a href={href('/shop/' + encodeURIComponent(f.shop.slug))} className="min-w-0 flex-1 text-ink no-underline hover:underline">
            <span className="block font-semibold" dir="auto">{f.shop.name}</span>
            <span className="flex items-center gap-1 text-[13px] text-muted"><MapPin size={13} aria-hidden="true" /><bdi>{f.shop.city}, {f.shop.state}</bdi></span>
            {f.closedToday && <span className="flex items-center gap-1 text-[13px] text-muted"><Clock3 size={13} aria-hidden="true" />{t('acct.closedToday', { date: f.closedToday.backOn })}</span>}
            {f.hoursToday && <span className={'flex items-center gap-1 text-[13px] ' + (f.openNow ? 'font-semibold text-live-ink' : 'text-muted')}><Clock3 size={13} aria-hidden="true" />{f.openNow ? t('acct.openNow', { hours: f.hoursToday }) : f.opensNext ? t('acct.opens', { time: f.opensNext }) : t('acct.today', { hours: f.hoursToday })}</span>}
            {f.nextBazaarDay && <span className="flex items-center gap-1 text-[13px] text-muted"><CalendarDays size={13} aria-hidden="true" />{t.rich('acct.boothAt', { name: <bdi>{f.nextBazaarDay.name}</bdi>, date: dateOnly(f.nextBazaarDay.startsAt, locale) })}</span>}
          </a>
          <button type="button" className={small} onClick={() => unfollow(f.shop.slug)} aria-label={t('acct.unfollowName', { name: f.shop.name })}>{t('acct.unfollow')}</button>
        </li>)}</ul>
        : <EmptyState icon={UserPlus} title={t('acct.noFollows')} body={t('acct.noFollowsBody')} cta={EMPTY_CTA.meetTheMakers} />}</Async>
    </section>
  </div>
}
