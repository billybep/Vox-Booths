'use client'
// Language switcher for the buyer storefront, following common guidance for two-to-four languages:
// - each language is written in its own script ("English", "العربية"), never shown as a flag;
// - a globe icon, which people recognise as "language", sits with the other display preferences (next to the theme
//   switch) at the end of the header, so it mirrors to the left in Arabic; phones find it at the top of the menu and in the
//   footer, the other place people look for it;
// - choosing is one tap, the choice is remembered (cookie), and the page is never switched by IP or browser guesswork.
import { useEffect, useRef, useState } from 'react'
import { Check, Globe } from 'lucide-react'
import { LOCALES, type Locale } from '../i18n/config'
import { changeLocale, useLocale, useT } from '../i18n'

const nameOf = (code: Locale) => LOCALES.find((l) => l.code === code)!.name

/** Header: a globe button that opens a short list (desktop and tablet). */
export function LanguageMenu({ className = '' }: { className?: string }) {
  const locale = useLocale(), t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector<HTMLButtonElement>('button')?.focus() } }
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc)
    ref.current?.querySelector<HTMLButtonElement>('[role=menuitemradio][aria-checked=true]')?.focus()
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]') || [])]
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  return <div ref={ref} className={'relative ' + className}>
    <button type="button" data-testid="language-menu" onClick={() => setOpen((v) => !v)} aria-haspopup="true" aria-expanded={open}
      aria-label={t('lang.change', { name: nameOf(locale) })} title={t('lang.label')}
      className="btn-reset relative inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink hover:bg-cream hover:text-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vb-blue">
      <Globe size={20} aria-hidden="true" />
    </button>
    {open && <div role="menu" aria-label={t('lang.label')} onKeyDown={move}
      className="absolute end-0 top-[calc(100%+8px)] z-40 flex min-w-44 flex-col rounded-2xl border border-line bg-surface p-1.5 shadow-[0_14px_34px_rgba(16,36,72,.12)]">
      {LOCALES.map((l) => {
        const current = l.code === locale
        return <button key={l.code} type="button" role="menuitemradio" aria-checked={current}
          onClick={() => { setOpen(false); if (!current) changeLocale(l.code) }}
          className={'btn-reset flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 text-start text-sm hover:bg-hover hover:text-vb-link ' + (current ? 'font-bold text-ink' : 'font-medium text-ink-2')}>
          <span lang={l.code} dir={l.dir}>{l.name}</span>{current && <Check size={16} aria-hidden="true" className="text-vb-blue-text" />}
        </button>
      })}
    </div>}
  </div>
}

/** Phone menu and footer: every language as a button, the current one marked. `tone` picks colours for the dark footer band. */
export function LanguageOptions({ tone = 'surface', className = '' }: { tone?: 'surface' | 'band'; className?: string }) {
  const locale = useLocale(), t = useT()
  const base = tone === 'band'
    ? 'inline-flex min-h-9 items-center rounded-full border px-3 text-[13px] no-underline focus-visible:outline-white '
    : 'inline-flex min-h-11 flex-1 items-center justify-center rounded-full border px-4 text-sm font-semibold '
  const on = tone === 'band' ? 'border-white bg-white/10 font-semibold text-white' : 'border-ink bg-fill text-on-fill'
  const off = tone === 'band' ? 'border-[light-dark(#3A4A62,#33373E)] text-band-ink hover:text-white' : 'border-outline text-ink hover:bg-cream'
  return <div role="group" aria-label={t('lang.label')} data-testid={tone === 'band' ? 'language-footer' : 'language-sheet'} className={'flex items-center gap-2 ' + className}>
    <Globe size={tone === 'band' ? 15 : 17} aria-hidden="true" className="shrink-0" />
    {LOCALES.map((l) => {
      const current = l.code === locale
      return <button key={l.code} type="button" lang={l.code} dir={l.dir} aria-pressed={current}
        onClick={() => { if (!current) changeLocale(l.code) }} className={'btn-reset cursor-pointer ' + base + (current ? on : off)}>{l.name}</button>
    })}
  </div>
}
