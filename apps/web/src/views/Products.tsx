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

const STATES = US_STATES as Record<string, string>
const PAGE_SIZE = 24
// Facets the API supports (GET /api/products?tags=…). Price is a separate range filter below; rating filters need API
// support first (decision 10) and are deliberately not shown.
const GROUPS: { title: string; options: [string, string][] }[] = [
  // 'personalized' is offered as Personalized Gifts in the Category group above, so it is not repeated here.
  { title: 'Item type', options: [['made-to-order', 'Made to order'], ['vintage', 'Vintage']] },
  { title: 'Delivery', options: [['free-shipping', 'Free shipping'], ['pickup', 'Local pickup']] },
  { title: 'Availability', options: [['in-stock', 'In stock'], ['on-sale', 'On sale']] },
]
const TAG_LABEL = Object.fromEntries(GROUPS.flatMap((g) => g.options))
const SORTS: [string, string][] = [['relevance', 'Best match'], ['newest', 'Newest'], ['rating', 'Top rated'], ['price-asc', 'Price: low to high'], ['price-desc', 'Price: high to low']]

interface Filters { q: string; category: string; state: string; tags: string[]; sort: string; page: number; minPriceCents?: number; maxPriceCents?: number }
type SetFilters = (patch: Partial<Filters>) => void

function FilterPanel({ filters, set, categories, idPrefix }: { filters: Filters; set: SetFilters; categories: any[]; idPrefix: string }) {
  const legend = 'm-0 mb-1 p-0 text-[12px] font-bold uppercase tracking-[.1em] text-muted'
  const option = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1 text-[15px] text-ink hover:text-vb-link lg:min-h-10 lg:text-sm'
  const toggle = (id: string) => set({ tags: filters.tags.includes(id) ? filters.tags.filter((t) => t !== id) : [...filters.tags, id] })
  return <div className="flex flex-col gap-6">
    <fieldset className="m-0 border-0 p-0">
      <legend className={legend}>Category</legend>
      {[null, ...browseEntries(categories)].map((entry) => <label key={entry?.key ?? 'all'} className={option}>
        <input type="radio" name={idPrefix + '-category'} checked={isBrowseSelected(entry, filters)} onChange={() => set(browseSelection(entry, filters))} className="size-[18px] shrink-0 accent-vb-blue" />
        <span className={isBrowseSelected(entry, filters) ? 'font-semibold' : ''}>{entry?.name ?? 'All categories'}</span>
      </label>)}
    </fieldset>
    {GROUPS.map((g) => <fieldset key={g.title} className="m-0 border-0 p-0">
      <legend className={legend}>{g.title}</legend>
      {g.options.map(([id, label]) => <label key={id} className={option}>
        <input type="checkbox" checked={filters.tags.includes(id)} onChange={() => toggle(id)} className="size-[18px] shrink-0 accent-vb-blue" />{label}
      </label>)}
    </fieldset>)}
    <PriceFilter filters={filters} set={set} idPrefix={idPrefix} legend={legend} />
    <div>
      <label htmlFor={idPrefix + '-state'} className={legend + ' block'}>Ships from</label>
      <select id={idPrefix + '-state'} value={filters.state} onChange={(e) => set({ state: e.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-outline bg-surface px-2.5 text-[15px] text-ink lg:text-sm">
        <option value="">Anywhere in the US</option>
        {Object.entries(STATES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
      </select>
    </div>
  </div>
}

// Dollars in the inputs; integer cents in the URL and the API.
function PriceFilter({ filters, set, idPrefix, legend }: { filters: Filters; set: SetFilters; idPrefix: string; legend: string }) {
  const [min, setMin] = useState(centsToInput(filters.minPriceCents)), [max, setMax] = useState(centsToInput(filters.maxPriceCents)), [error, setError] = useState('')
  useEffect(() => { setMin(centsToInput(filters.minPriceCents)); setMax(centsToInput(filters.maxPriceCents)); setError('') }, [filters.minPriceCents, filters.maxPriceCents])
  const apply = (e: FormEvent) => {
    e.preventDefault()
    const lo = parseDollars(min), hi = parseDollars(max)
    if (lo === undefined || hi === undefined) return setError('Enter amounts like 25 or 25.50, up to $100,000.')
    if (lo != null && hi != null && lo > hi) return setError('The maximum must be at least the minimum.')
    setError(''); set({ minPriceCents: lo ?? undefined, maxPriceCents: hi ?? undefined })
  }
  const input = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-outline bg-surface px-2.5 text-[15px] text-ink'
  return <form onSubmit={apply} noValidate aria-labelledby={idPrefix + '-price'} className="m-0">
    <p id={idPrefix + '-price'} className={legend}>Price</p>
    <div className="flex items-end gap-2">
      <label className="min-w-0 flex-1 text-[13px] text-muted">Min ($)<input id={idPrefix + '-price-min'} inputMode="decimal" placeholder="0" value={min} onChange={(e) => setMin(e.target.value)} aria-invalid={!!error} className={input} /></label>
      <span aria-hidden="true" className="pb-3 text-muted">–</span>
      <label className="min-w-0 flex-1 text-[13px] text-muted">Max ($)<input id={idPrefix + '-price-max'} inputMode="decimal" placeholder="Any" value={max} onChange={(e) => setMax(e.target.value)} aria-invalid={!!error} className={input} /></label>
    </div>
    <FieldError message={error} />
    <button type="submit" className="vbx-btn-outline mt-2 min-h-11 w-full">Apply price</button>
  </form>
}

function FilterSheet({ open, onClose, total, children }: { open: boolean; onClose: () => void; total: number | null; children: ReactNode }) {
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
    <button type="button" tabIndex={-1} aria-label="Close filters" onClick={onClose} className="btn-reset absolute inset-0 bg-scrim" />
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="filter-sheet-title"
      className="absolute inset-x-0 bottom-0 flex max-h-[88vh] flex-col rounded-t-2xl bg-surface shadow-[0_-12px_32px_rgba(16,36,72,.18)] md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[400px] md:rounded-none">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
        <h2 id="filter-sheet-title" className="m-0 font-sans text-base font-bold tracking-normal">Filters</h2>
        <button type="button" onClick={onClose} aria-label="Close filters" className="btn-reset grid size-11 place-items-center rounded-lg hover:bg-hover"><X size={22} /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-5">{children}</div>
      <div className="shrink-0 border-t border-line p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
        <button type="button" onClick={onClose} className="vbx-btn w-full">{total == null ? 'Show results' : `Show ${total} ${total === 1 ? 'item' : 'items'}`}</button>
      </div>
    </div>
  </div>
}

function Pagination({ page, pages, linkFor }: { page: number; pages: number; linkFor: (p: number) => string }) {
  if (pages <= 1) return null
  const nums = [...new Set([1, page - 1, page, page + 1, pages].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b)
  const cell = 'grid min-w-11 h-11 place-items-center rounded-xl px-3 text-sm font-semibold no-underline'
  return <nav aria-label="Pages" className="mt-10 flex items-center justify-center gap-1.5">
    {page > 1 ? <a className={cell + ' text-ink hover:bg-surface'} href={href(linkFor(page - 1))} aria-label="Previous page"><ChevronLeft size={18} /></a> : <span className={cell + ' text-[light-dark(#9AA6B5,#4E5560)]'} aria-hidden="true"><ChevronLeft size={18} /></span>}
    {nums.map((n, i) => <span key={n} className="flex items-center gap-1.5">
      {i > 0 && n - nums[i - 1] > 1 && <span aria-hidden="true" className="px-1 text-muted">…</span>}
      {n === page ? <span aria-current="page" className={cell + ' bg-ink text-on-fill'}>{n}</span> : <a className={cell + ' text-ink hover:bg-surface'} href={href(linkFor(n))} aria-label={`Page ${n}`}>{n}</a>}
    </span>)}
    {page < pages ? <a className={cell + ' text-ink hover:bg-surface'} href={href(linkFor(page + 1))} aria-label="Next page"><ChevronRight size={18} /></a> : <span className={cell + ' text-[light-dark(#9AA6B5,#4E5560)]'} aria-hidden="true"><ChevronRight size={18} /></span>}
  </nav>
}

export function Products({ params }: { params: URLSearchParams }) {
  const filters: Filters = {
    q: params.get('q') || '', category: params.get('category') || '', state: params.get('state') || '',
    tags: (params.get('tags') || '').split(',').filter(Boolean), sort: params.get('sort') || '', page: Math.max(1, Number(params.get('page')) || 1),
    minPriceCents: readCents(params.get('minPriceCents')), maxPriceCents: readCents(params.get('maxPriceCents')),
  }
  const [sheet, setSheet] = useState(false)
  // Any filter change returns to page 1; page links are real <a> elements (see Pagination).
  const set: SetFilters = (patch) => navigate(withQuery('/products', { ...filters, page: undefined, ...patch, ...(patch.page && patch.page > 1 ? { page: patch.page } : {}) }), { replace: true })
  const linkFor = (page: number) => withQuery('/products', { ...filters, page: page > 1 ? page : undefined })
  const categories = useResource<any[]>(() => api.catalog.categories(), [])
  const result = useResource<{ items: any[]; total: number; didYouMean?: string | null }>(() => api.catalog.products({ ...filters, tags: filters.tags.join(','), limit: PAGE_SIZE }), [params.toString()])
  const cats = categories.data || []
  const catName = filters.category ? categoryLabel(filters.category, cats) : ''
  const title = filters.q ? `Results for “${filters.q}”` : filters.state && !catName ? `Made in ${STATES[filters.state]}` : catName || (filters.tags.length === 1 && filters.tags[0] === 'personalized' ? 'Personalized Gifts' : 'Shop All')
  const total = result.data?.total ?? null
  const pages = total ? Math.ceil(total / PAGE_SIZE) : 1
  const first = (filters.page - 1) * PAGE_SIZE + 1
  const active: { key: string; label: string; clear: Partial<Filters> }[] = [
    ...(filters.q ? [{ key: 'q', label: `“${filters.q}”`, clear: { q: '' } }] : []),
    ...(catName ? [{ key: 'cat', label: catName, clear: { category: '' } }] : []),
    ...filters.tags.map((t) => ({ key: t, label: TAG_LABEL[t] || t, clear: { tags: filters.tags.filter((x) => x !== t) } })),
    ...(filters.state ? [{ key: 'state', label: `Ships from ${STATES[filters.state]}`, clear: { state: '' } }] : []),
    ...(filters.minPriceCents != null || filters.maxPriceCents != null ? [{ key: 'price', label: priceLabel(filters.minPriceCents, filters.maxPriceCents), clear: { minPriceCents: undefined, maxPriceCents: undefined } }] : []),
  ]
  const filterCount = active.filter((a) => a.key !== 'q').length

  return <div className="vb-shell pb-16 pt-6 md:pt-8">
    <p className="m-0 mb-2 text-[11px] font-bold uppercase tracking-[.14em] text-vb-blue-text">Discover &amp; Shop</p>
    <h1 className="m-0 font-display text-[30px] font-semibold leading-tight tracking-[-.02em] [text-wrap:balance] md:text-[40px]"><WordReveal text={String(title)} /></h1>
    <p className="m-0 mt-2 max-w-[42rem] text-[15px] leading-relaxed text-muted">Handmade, personalized and vintage goods from independent makers across the United States.</p>

    <div className="mt-6 lg:grid lg:grid-cols-[232px_minmax(0,1fr)] lg:gap-10">
      <aside aria-label="Filters" className="hidden lg:block">
        <div className="sticky top-[132px] pb-6 pr-2"><FilterPanel filters={filters} set={set} categories={cats} idPrefix="side" /></div>
      </aside>

      <div className="min-w-0">
        <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setSheet(true)} className="vbx-btn-outline lg:hidden" aria-haspopup="dialog">
              <SlidersHorizontal size={17} aria-hidden="true" /> Filters{filterCount ? ` (${filterCount})` : ''}
            </button>
            <span aria-live="polite" className="text-sm text-muted">{total == null ? '' : total === 0 ? 'No items' : <>
              {pages > 1 && <span className="max-sm:hidden">{first}–{Math.min(first + PAGE_SIZE - 1, total)} of </span>}{total} {total === 1 ? 'item' : 'items'}
            </>}</span>
          </div>
          <label className="flex items-center gap-2 text-sm text-muted"><span className="max-sm:sr-only">Sort by</span>
            <select value={filters.sort || (filters.q ? 'relevance' : 'newest')} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort by" className="min-h-11 rounded-lg border border-outline bg-surface px-2.5 text-sm font-medium text-ink">
              {SORTS.filter(([v]) => v !== 'relevance' || filters.q).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
        </div>

        {active.length > 0 && <ul aria-label="Active filters" className="m-0 mt-3 flex list-none flex-wrap items-center gap-2 p-0">
          {active.map((a) => <li key={a.key}><button type="button" onClick={() => set(a.clear)} className="btn-reset vbx-chip border-vb-blue bg-vb-wash text-chip-ink" aria-label={`Remove filter: ${a.label}`}>{a.label} <X size={14} aria-hidden="true" /></button></li>)}
          <li><button type="button" onClick={() => navigate('/products', { replace: true })} className="btn-reset min-h-10 px-2 text-sm font-semibold text-vb-link underline">Clear all</button></li>
        </ul>}

        {filters.q && result.data?.didYouMean && <p role="status" className="m-0 mt-3 text-sm text-muted">
          Showing results for <b className="text-ink">“{result.data.didYouMean}”</b>. No exact matches for “{filters.q}”.{' '}
          <button type="button" onClick={() => set({ q: result.data!.didYouMean! })} className="btn-reset font-semibold text-vb-link underline">Search “{result.data.didYouMean}”</button>
        </p>}
        <div className="mt-5">
          {result.loading && !result.data
            ? <Skeleton variant="grid" count={8} className="lg:grid-cols-3 xl:grid-cols-4" label="Loading products…" />
            : result.error ? <ErrorState error={result.error} onRetry={result.reload} />
            : result.data!.items.length
              ? <ProductGrid className={'lg:grid-cols-3 xl:grid-cols-4 ' + (result.loading ? 'opacity-60' : '')}>{result.data!.items.map((p, i) => <li key={p.id}><ProductCard product={p} eager={i < 4} /></li>)}</ProductGrid>
              : <EmptyState title="No items match" body="Try another keyword, category or state." action={<button className="vb-button" onClick={() => navigate('/products')}>Clear filters</button>} />}
        </div>
        <Pagination page={filters.page} pages={pages} linkFor={linkFor} />
      </div>
    </div>

    <FilterSheet open={sheet} onClose={() => setSheet(false)} total={total}>
      <FilterPanel filters={filters} set={set} categories={cats} idPrefix="sheet" />
    </FilterSheet>
  </div>
}
