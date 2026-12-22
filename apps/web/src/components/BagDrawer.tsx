'use client'
// Mini bag: after Add to bag, a panel slides in from the side (from the bottom on phones) with the item that was added,
// how many items the bag holds, and the next steps (Checkout, View bag, Keep shopping). It is a modal dialog: Escape,
// the close button, the backdrop and Keep shopping close it, focus moves into it and back to where it was. Prices are
// the ones the product page already shows (from the API); bag totals stay on the bag page, which asks the API for a quote.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, X } from 'lucide-react'
import { Media } from './Cards'
import { useCart } from '../state/cart'
import { formatCents } from '../lib/format'
import { href } from '../lib/router'
import { useT } from '../i18n'

export interface AddedItem { slug: string; title: string; image?: string | null; option?: string | null; quantity: number; unitCents: number }
const BagDrawerContext = createContext<{ show: (item: AddedItem) => void }>({ show: () => {} })
export const useBagDrawer = () => useContext(BagDrawerContext)

export function BagDrawerProvider({ children }: { children: ReactNode }) {
  const [item, setItem] = useState<AddedItem | null>(null)
  const show = useCallback((next: AddedItem) => setItem(next), [])
  return <BagDrawerContext.Provider value={{ show }}>
    {children}
    {item && <BagDrawer item={item} onClose={() => setItem(null)} />}
  </BagDrawerContext.Provider>
}

function BagDrawer({ item, onClose }: { item: AddedItem; onClose: () => void }) {
  const t = useT()
  const { count } = useCart()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    panel.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    const root = document.documentElement, overflow = root.style.overflow
    root.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose() }
      if (e.key !== 'Tab' || !panel.current) return
      // Keep Tab inside the dialog.
      const focusable = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')]
      const first = focusable[0], last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey); root.style.overflow = overflow; if (before?.isConnected) before.focus() }
  }, [onClose])
  return <div className="fixed inset-0 z-[60]" data-bag-drawer>
    <div className="vb-drawer-backdrop absolute inset-0 bg-[#0B1730]/45" onClick={onClose} aria-hidden="true" />
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="bag-drawer-title"
      className="vb-drawer absolute inset-x-0 bottom-0 flex max-h-[85vh] flex-col rounded-t-2xl bg-surface pb-[env(safe-area-inset-bottom)] shadow-[0_-12px_40px_rgba(11,23,48,.25)] sm:inset-y-0 sm:start-auto sm:end-0 sm:max-h-none sm:w-[400px] sm:rounded-none sm:shadow-[-12px_0_40px_rgba(11,23,48,.2)] sm:rtl:shadow-[12px_0_40px_rgba(11,23,48,.2)]">
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
        <h2 id="bag-drawer-title" className="m-0 flex items-center gap-2 font-sans text-[17px] font-bold text-ink"><CheckCircle2 size={20} className="text-success" aria-hidden="true" />{t('drawer.added')}</h2>
        <button type="button" onClick={onClose} aria-label={t('drawer.close')} className="btn-reset grid size-11 place-items-center rounded-full text-ink hover:bg-canvas"><X size={20} /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-5">
        <div className="flex gap-4">
          <Media src={item.image || undefined} alt="" className="size-20 shrink-0 rounded-lg bg-photo" />
          <div className="min-w-0">
            <p className="m-0 line-clamp-2 text-[15px] font-semibold text-ink" dir="auto">{item.title}</p>
            {item.option && <p className="m-0 mt-0.5 text-sm text-muted" dir="auto">{item.option}</p>}
            <p className="m-0 mt-1 text-sm text-muted">{t('drawer.qty', { count: item.quantity })} · <b className="text-ink"><bdi dir="ltr">{formatCents(item.unitCents)}</bdi></b></p>
          </div>
        </div>
        <p className="m-0 mt-5 rounded-lg bg-canvas px-4 py-3 text-sm text-ink">{count === 1 ? t('drawer.bagOne') : t('drawer.bagMany', { count })}</p>
      </div>
      <div className="flex flex-col gap-2.5 border-t border-line px-5 py-4">
        <a href={href('/checkout')} onClick={onClose} className="vbx-btn w-full justify-center no-underline">{t('drawer.checkout')}</a>
        <a href={href('/cart')} onClick={onClose} data-autofocus className="vbx-btn-outline w-full justify-center no-underline">{t('drawer.viewBag')}</a>
        <button type="button" onClick={onClose} className="btn-reset min-h-11 text-sm font-semibold text-vb-link hover:underline">{t('drawer.keepShopping')}</button>
      </div>
    </div>
  </div>
}
