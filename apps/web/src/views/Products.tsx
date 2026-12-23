'use client'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, SlidersHorizontal, X } from 'lucide-react'
import { US_STATES, categoryLabel } from '@voxbazaar/shared'
import { browseEntries, browseSelection, isBrowseSelected } from '../lib/browse'
import { api } from '../api'
import { useResource } from '../lib/useResource'
import { ProductCard, ProductGrid } from '../components/Cards'
import { EmptyState, ErrorState, Skeleton, FieldError } from '../components/ui'
import { href, navigate, withQuery } from '../lib/router'
import { centsToInput, parseDollars, priceLabel, readCents } from '../lib/priceFilter'
import { WordReveal } from '../motion/WordReveal'
import { flipRtl, useLocale, useT, type MessageKey } from '../i18n'

const STATES = US_STATES as Record<string, string>
const PAGE_SIZE = 24
// Phones and tablets (below Tailwind's lg, 64rem) get a Load more button; desktop keeps page links. Baymard's listing
// research: Load more lets people browse further than page links, and the count + bar tells them how far they are.
const LOAD_MORE_QUERY = '(max-width: 63.98rem)'
function useLoadMoreLayout() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia(LOAD_MORE_QUERY), update = () => setOn(mq.matches)
    update(); mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return on
}
// Facets the API supports (GET /api/products?tags=…). Price is a separate range filter below; rating filters need API
// support first (decision 10) and are deliberately not shown.
const GROUPS: { title: MessageKey; options: [string, MessageKey][] }[] = [
  // 'personalized' is offered as Personalized Gifts in the Category group above, so it is not repeated here.
  { title: 'products.itemType', options: [['made-to-order', 'card.madeToOrder'], ['vintage', 'card.vintage']] },
  { title: 'products.delivery', options: [['free-shipping', 'ship.free'], ['pickup', 'products.localPickup']] },
  { title: 'products.availability', options: [['in-stock', 'products.inStock'], ['on-sale', 'products.onSale']] },
]
const TAG_LABEL: Record<string, MessageKey> = Object.fromEntries(GROUPS.flatMap((g) => g.options))
const SORTS: [string, MessageKey][] = [['relevance', 'products.sort.relevance'], ['newest', 'products.sort.newest'], ['rating', 'products.sort.rating'], ['price-asc', 'products.sort.priceAsc'], ['price-desc', 'products.sort.priceDesc']]

interface Filters { q: string; category: string; state: string; tags: string[]; sort: string; page: number; minPriceCents?: number; maxPriceCents?: number }
type SetFilters = (patch: Partial<Filters>) => void

function FilterPanel({ filters, set, categories, idPrefix }: { filters: Filters; set: SetFilters; categories: any[]; idPrefix: string }) {
  const t = useT()
  const legend = 'm-0 mb-1 p-0 text-[12px] font-bold uppercase tracking-[.1em] text-muted'
  const option = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1 text-[15px] text-ink hover:text-vb-link lg:min-h-10 lg:text-sm'
  const toggle = (id: string) => set({ tags: filters.tags.includes(id) ? filters.tags.filter((t) => t !== id) : [...filters.tags, id] })
  return <div className="flex flex-col gap-6">
    <fieldset className="m-0 border-0 p-0">
      <legend className={legend}>{t('products.category')}</legend>
      {[null, ...browseEntries(categories)].map((entry) => <label key={entry?.key ?? 'all'} className={option}>
        <input type="radio" name={idPrefix + '-category'} checked={isBrowseSelected(entry, filters)} onChange={() => set(browseSelection(entry, filters))} className="size-[18px] shrink-0 accent-vb-blue" />
        <span className={isBrowseSelected(entry, filters) ? 'font-semibold' : ''}>{entry?.name ?? t('products.allCategories')}</span>
      </label>)}
    </fieldset>
    {GROUPS.map((g) => <fieldset key={g.title} className="m-0 border-0 p-0">
      <legend className={legend}>{t(g.title)}</legend>
      {g.options.map(([id, label]) => <label key={id} className={option}>
        <input type="checkbox" checked={filters.tags.includes(id)} onChange={() => toggle(id)} className="size-[18px] shrink-0 accent-vb-blue" />{t(label)}
      </label>)}
    </fieldset>)}
    <PriceFilter filters={filters} set={set} idPrefix={idPrefix} legend={legend} />
    <div>
      <label htmlFor={idPrefix + '-state'} className={legend + ' block'}>{t('products.shipsFrom')}</label>
      <select id={idPrefix + '-state'} value={filters.state} onChange={(e) => set({ state: e.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-outline bg-surface px-2.5 text-[15px] text-ink lg:text-sm">
        <option value="">{t('products.anywhere')}</option>
        {Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
      </select>
    </div>
  </div>
}

// Dollars in the inputs; integer cents in the URL and the API. The range applies on its own like every other filter:
// a moment after typing stops, when a field loses focus, or on Enter. Quick ranges apply at once.
const PRICE_DELAY_MS = 700
const PRICE_PRESETS: [number | undefined, number | undefined][] = [[undefined, 2500], [2500, 5000], [5000, 10000], [10000, undefined]]
function PriceFilter({ filters, set, idPrefix, legend }: { filters: Filters; set: SetFilters; idPrefix: string; legend: string }) {
  const t = useT(), locale = useLocale()
  const [min, setMin] = useState(centsToInput(filters.minPriceCents)), [max, setMax] = useState(centsToInput(filters.maxPriceCents)), [error, setError] = useState('')
  // Each field follows its own URL value only when that value changes (Clear all, a chip, a quick range, Back), so
  // applying the minimum never wipes a maximum that is still being typed.
  useEffect(() => { setMin(centsToInput(filters.minPriceCents)); setError('') }, [filters.minPriceCents])
  useEffect(() => { setMax(centsToInput(filters.maxPriceCents)); setError('') }, [filters.maxPriceCents])
  const apply = (lowText = min, highText = max) => {
    const lo = parseDollars(lowText), hi = parseDollars(highText)
    if (lo === undefined || hi === undefined) return setError(t('products.priceFormat'))
    if (lo != null && hi != null && lo > hi) return setError(t('products.priceOrder'))
    setError('')
    if ((lo ?? undefined) !== filters.minPriceCents || (hi ?? undefined) !== filters.maxPriceCents) set({ minPriceCents: lo ?? undefined, maxPriceCents: hi ?? undefined })
  }
  // Typing: apply once the visitor pauses. The timer restarts with every keystroke.
  useEffect(() => {
    if (min === centsToInput(filters.minPriceCents) && max === centsToInput(filters.maxPriceCents)) return
    const timer = setTimeout(() => apply(), PRICE_DELAY_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [min, max])
  const input = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-outline bg-surface px-2.5 text-[15px] text-ink'
  return <form onSubmit={(e: FormEvent) => { e.preventDefault(); apply() }} noValidate aria-labelledby={idPrefix + '-price'} className="m-0">
    <p id={idPrefix + '-price'} className={legend}>{t('products.price')}</p>
    <div className="mb-2.5 flex flex-wrap gap-1.5" role="group" aria-label={t('products.priceQuick')}>
      {PRICE_PRESETS.map(([lo, hi]) => {
        const active = filters.minPriceCents === lo && filters.maxPriceCents === hi
        return <button key={`${lo}-${hi}`} type="button" aria-pressed={active} onClick={() => set(active ? { minPriceCents: undefined, maxPriceCents: undefined } : { minPriceCents: lo, maxPriceCents: hi })}
          className={'btn-reset min-h-9 rounded-full border px-3 text-[13px] font-semibold ' + (active ? 'border-ink bg-ink text-surface' : 'border-outline bg-surface text-ink hover:border-ink')}>{priceLabel(lo, hi, locale)}</button>
      })}
    </div>
    <div className="flex items-end gap-2">
      <label className="min-w-0 flex-1 text-[13px] text-muted">{t('products.min')}<input id={idPrefix + '-price-min'} inputMode="decimal" enterKeyHint="search" placeholder="0" value={min} onChange={(e) => setMin(e.target.value)} onBlur={() => apply()} aria-invalid={!!error} className={input} /></label>
      <span aria-hidden="true" className="pb-3 text-muted">–</span>
      <label className="min-w-0 flex-1 text-[13px] text-muted">{t('products.max')}<input id={idPrefix + '-price-max'} inputMode="decimal" enterKeyHint="search" placeholder={t('products.any')} value={max} onChange={(e) => setMax(e.target.value)} onBlur={() => apply()} aria-invalid={!!error} className={input} /></label>
    </div>
    <FieldError message={error} />
  </form>
}

function FilterSheet({ open, onClose, total, children }: { open: boolean; onClose: () => void; total: number | null; children: ReactNode }) {
  const t = useT()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    panel.current?.querySelector<HTMLElement>('button')?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = prev; document.removeEventListener('keydown', onKey) }
  }, [open, onClose])
  if (!open) return null
  return <div className="fixed inset-0 z-50 lg:hidden">
    <button type="button" tabIndex={-1} aria-label={t('products.closeFilters')} onClick={onClose} className="btn-reset absolute inset-0 bg-scrim" />
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="filter-sheet-title"
      className="absolute inset-x-0 bottom-0 flex max-h-[88vh] flex-col rounded-t-2xl bg-surface shadow-[0_-12px_32px_rgba(16,36,72,.18)] md:inset-y-0 md:start-auto md:end-0 md:max-h-none md:w-[400px] md:rounded-none">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
        <h2 id="filter-sheet-title" className="m-0 font-sans text-base font-bold tracking-normal">{t('products.filters')}</h2>
        <button type="button" onClick={onClose} aria-label={t('products.closeFilters')} className="btn-reset grid size-11 place-items-center rounded-lg hover:bg-hover"><X size={22} /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-5">{children}</div>
      <div className="shrink-0 border-t border-line p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
        <button type="button" onClick={onClose} className="vbx-btn w-full">{total == null ? t('products.showResults') : t('products.show', { items: t.n('unit.items', total) })}</button>
      </div>
    </div>
  </div>
}

function LoadMore({ shown, total, busy, href: next, onMore }: { shown: number; total: number | null; busy: boolean; href: string; onMore: () => void }) {
  const t = useT()
  if (!total || shown === 0) return null
  const pct = Math.min(100, Math.round((shown / total) * 100))
  return <div className="mt-10 flex flex-col items-center gap-3" data-load-more>
    <p className="m-0 text-sm text-muted" aria-live="polite">{t.rich('products.viewedOf', { shown: <b className="font-semibold text-ink">{shown}</b>, items: t.n('unit.items', total) })}</p>
    <div aria-hidden="true" className="h-1 w-48 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-ink transition-[width] duration-300" style={{ width: pct + '%' }} /></div>
    {shown < total && <a href={href(next)} onClick={(e) => { e.preventDefault(); if (!busy) onMore() }} aria-disabled={busy || undefined}
      className={'vbx-btn-outline mt-1 min-h-12 min-w-[min(100%,18rem)] justify-center ' + (busy ? 'opacity-60' : '')}>{busy ? t('products.loadingMore') : t('products.loadMore')}</a>}
  </div>
}

function Pagination({ page, pages, linkFor }: { page: number; pages: number; linkFor: (p: number) => string }) {
  const t = useT()
  if (pages <= 1) return null
  const nums = [...new Set([1, page - 1, page, page + 1, pages].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b)
  const cell = 'grid min-w-11 h-11 place-items-center rounded-xl px-3 text-sm font-semibold no-underline'
  return <nav aria-label={t('products.pages')} className="mt-10 flex items-center justify-center gap-1.5">
    {page > 1 ? <a className={cell + ' text-ink hover:bg-surface'} href={href(linkFor(page - 1))} aria-label={t('products.prevPage')}><ChevronLeft size={18} className={flipRtl} /></a> : <span className={cell + ' text-[light-dark(#9AA6B5,#4E5560)]'} aria-hidden="true"><ChevronLeft size={18} className={flipRtl} /></span>}
    {nums.map((n, i) => <span key={n} className="flex items-center gap-1.5">
      {i > 0 && n - nums[i - 1] > 1 && <span aria-hidden="true" className="px-1 text-muted">…</span>}
      {n === page ? <span aria-current="page" className={cell + ' bg-ink text-on-fill'}>{n}</span> : <a className={cell + ' text-ink hover:bg-surface'} href={href(linkFor(n))} aria-label={t('products.page', { n })}>{n}</a>}
    </span>)}
    {page < pages ? <a className={cell + ' text-ink hover:bg-surface'} href={href(linkFor(page + 1))} aria-label={t('products.nextPage')}><ChevronRight size={18} className={flipRtl} /></a> : <span className={cell + ' text-[light-dark(#9AA6B5,#4E5560)]'} aria-hidden="true"><ChevronRight size={18} className={flipRtl} /></span>}
  </nav>
}

export function Products({ params }: { params: URLSearchParams }) {
  const filters: Filters = {
    q: params.get('q') || '', category: params.get('category') || '', state: params.get('state') || '',
    tags: (params.get('tags') || '').split(',').filter(Boolean), sort: params.get('sort') || '', page: Math.max(1, Number(params.get('page')) || 1),
    minPriceCents: readCents(params.get('minPriceCents')), maxPriceCents: readCents(params.get('maxPriceCents')),
  }
  const t = useT(), locale = useLocale()
  const [sheet, setSheet] = useState(false)
  // Any filter change returns to page 1; page links are real <a> elements (see Pagination).
  const set: SetFilters = (patch) => navigate(withQuery('/products', { ...filters, page: undefined, ...patch, ...(patch.page && patch.page > 1 ? { page: patch.page } : {}) }), { replace: true })
  const linkFor = (page: number) => withQuery('/products', { ...filters, page: page > 1 ? page : undefined })
  const categories = useResource<any[]>(() => api.catalog.categories(), [])
  const result = useResource<{ items: any[]; total: number; didYouMean?: string | null }>(() => api.catalog.products({ ...filters, tags: filters.tags.join(','), limit: PAGE_SIZE }), [params.toString()])
  // With Load more, ?page=N means "pages 1 to N": the earlier pages load too, so Back and a shared link show the same list.
  const loadMore = useLoadMoreLayout()
  // Load more hands the cards already on screen to the next render, so pages 1..N-1 are not fetched again and the list
  // never shrinks (the scroll position stays put). A fresh visit to ?page=N fetches them.
  const listKey = withQuery('/products', { ...filters, page: undefined })
  const carry = useRef<{ key: string; items: any[] } | null>(null)
  const earlier = useResource<any[]>(() => loadMore && filters.page > 1
    ? carry.current?.key === listKey && carry.current.items.length === (filters.page - 1) * PAGE_SIZE ? carry.current.items
    : Promise.all(Array.from({ length: filters.page - 1 }, (_, i) => api.catalog.products({ ...filters, tags: filters.tags.join(','), page: i + 1, limit: PAGE_SIZE }))).then((rs: any[]) => rs.flatMap((r) => r.items))
    : [], [params.toString(), loadMore])
  const firstNew = useRef<number | null>(null)
  const cats = categories.data || []
  const catName = filters.category ? categoryLabel(filters.category, cats) : ''
  const title = filters.q ? t('products.resultsFor', { q: filters.q }) : filters.state && !catName ? t('products.madeIn', { state: STATES[filters.state] }) : catName || t(filters.tags.length === 1 && filters.tags[0] === 'personalized' ? 'products.personalized' : 'products.title')
  const total = result.data?.total ?? null
  const pages = total ? Math.ceil(total / PAGE_SIZE) : 1
  const first = (filters.page - 1) * PAGE_SIZE + 1
  const active: { key: string; label: string; clear: Partial<Filters> }[] = [
    ...(filters.q ? [{ key: 'q', label: t('common.quoted', { text: filters.q }), clear: { q: '' } }] : []),
    ...(catName ? [{ key: 'cat', label: catName, clear: { category: '' } }] : []),
    ...filters.tags.map((tag) => ({ key: tag, label: TAG_LABEL[tag] ? t(TAG_LABEL[tag]) : tag, clear: { tags: filters.tags.filter((x) => x !== tag) } })),
    ...(filters.state ? [{ key: 'state', label: t('card.shipsFrom', { state: STATES[filters.state] }), clear: { state: '' } }] : []),
    ...(filters.minPriceCents != null || filters.maxPriceCents != null ? [{ key: 'price', label: priceLabel(filters.minPriceCents, filters.maxPriceCents, locale), clear: { minPriceCents: undefined, maxPriceCents: undefined } }] : []),
  ]
  const filterCount = active.filter((a) => a.key !== 'q').length
  // While page N loads, result still holds the previous page: show only the cards already loaded, never twice.
  const shown = loadMore && filters.page > 1 ? [...(earlier.data || []), ...(result.loading || earlier.loading ? [] : result.data?.items || [])] : (result.data?.items || [])
  // After Load more, keyboard and screen reader users land on the first new card instead of staying on the button.
  useEffect(() => {
    if (firstNew.current == null || result.loading || earlier.loading || shown.length <= firstNew.current) return
    const card = document.querySelector<HTMLElement>(`main li[data-index="${firstNew.current}"] a`)
    firstNew.current = null
    card?.focus({ preventScroll: true })
  }, [shown.length, result.loading, earlier.loading])

  return <div className="vb-shell pb-16 pt-6 md:pt-8">
    <p className="m-0 mb-2 text-[11px] font-bold uppercase tracking-[.14em] text-vb-blue-text">{t('nav.discoverShop')}</p>
    <h1 className="m-0 font-display text-[30px] font-semibold leading-tight tracking-[-.02em] [text-wrap:balance] md:text-[40px]"><WordReveal text={String(title)} /></h1>
    <p className="m-0 mt-2 max-w-[42rem] text-[15px] leading-relaxed text-muted">{t('products.intro')}</p>

    <div className="mt-6 lg:grid lg:grid-cols-[232px_minmax(0,1fr)] lg:gap-10">
      <aside aria-label={t('products.filters')} className="hidden lg:block">
        <div className="sticky top-[132px] pb-6 pe-2"><FilterPanel filters={filters} set={set} categories={cats} idPrefix="side" /></div>
      </aside>

      <div className="min-w-0">
        <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setSheet(true)} className="vbx-btn-outline lg:hidden" aria-haspopup="dialog">
              <SlidersHorizontal size={17} aria-hidden="true" /> {t('products.filters')}{filterCount ? ` (${filterCount})` : ''}
            </button>
            <span aria-live="polite" className="text-sm text-muted">{total == null ? '' : total === 0 ? t('products.noItems') : pages > 1
              ? <><span className="max-sm:hidden">{t.rich('products.rangeOf', { range: <bdi dir="ltr">{first}–{Math.min(first + PAGE_SIZE - 1, total)}</bdi>, items: t.n('unit.items', total) })}</span><span className="sm:hidden">{t.n('unit.items', total)}</span></>
              : t.n('unit.items', total)}</span>
          </div>
          <label className="flex items-center gap-2 text-sm text-muted"><span className="max-sm:sr-only">{t('products.sortBy')}</span>
            <select value={filters.sort || (filters.q ? 'relevance' : 'newest')} onChange={(e) => set({ sort: e.target.value })} aria-label={t('products.sortBy')} className="min-h-11 rounded-lg border border-outline bg-surface px-2.5 text-sm font-medium text-ink">
              {SORTS.filter(([v]) => v !== 'relevance' || filters.q).map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
            </select>
          </label>
        </div>

        {active.length > 0 && <ul aria-label={t('products.active')} className="m-0 mt-3 flex list-none flex-wrap items-center gap-2 p-0">
          {active.map((a) => <li key={a.key}><button type="button" onClick={() => set(a.clear)} className="btn-reset vbx-chip border-vb-blue bg-vb-wash text-chip-ink" aria-label={t('products.removeFilter', { label: a.label })}>{a.label} <X size={14} aria-hidden="true" /></button></li>)}
          <li><button type="button" onClick={() => navigate('/products', { replace: true })} className="btn-reset min-h-10 px-2 text-sm font-semibold text-vb-link underline">{t('products.clearAll')}</button></li>
        </ul>}

        {filters.q && result.data?.didYouMean && <p role="status" className="m-0 mt-3 text-sm text-muted">
          {t.rich('products.didYouMean', { suggestion: <b className="text-ink">{t('common.quoted', { text: result.data.didYouMean })}</b>, q: t('common.quoted', { text: filters.q }) })}{' '}
          <button type="button" onClick={() => set({ q: result.data!.didYouMean! })} className="btn-reset font-semibold text-vb-link underline">{t('products.searchFor', { q: t('common.quoted', { text: result.data.didYouMean }) })}</button>
        </p>}
        {/* Hidden heading for the results, so the cards' h3 titles follow an h2 (screen reader heading navigation). */}
        <h2 className="vb-sr-only">{t('products.listHeading')}</h2>
        <div className="mt-5">
          {result.loading && !result.data
            ? <Skeleton variant="grid" count={8} className="lg:grid-cols-3 xl:grid-cols-4" label={t('products.loading')} />
            : result.error ? <ErrorState error={result.error} onRetry={result.reload} />
            : result.data!.items.length
              ? <ProductGrid className={'lg:grid-cols-3 xl:grid-cols-4 ' + (result.loading ? 'opacity-60' : '')}>{shown.map((p, i) => <li key={p.id} data-index={i}><ProductCard product={p} eager={i < 4} /></li>)}</ProductGrid>
              : <EmptyState title={t('products.emptyTitle')} body={t('products.emptyBody')} action={<button className="vb-button" onClick={() => navigate('/products')}>{t('products.clearFilters')}</button>} />}
        </div>
        {loadMore ? <LoadMore shown={shown.length} total={total} busy={result.loading || earlier.loading} href={linkFor(filters.page + 1)} onMore={() => { firstNew.current = shown.length; carry.current = { key: listKey, items: shown }; navigate(linkFor(filters.page + 1), { replace: true, scroll: false }) }} />
          : <Pagination page={filters.page} pages={pages} linkFor={linkFor} />}
      </div>
    </div>

    <FilterSheet open={sheet} onClose={() => setSheet(false)} total={total}>
      <FilterPanel filters={filters} set={set} categories={cats} idPrefix="sheet" />
    </FilterSheet>
  </div>
}
