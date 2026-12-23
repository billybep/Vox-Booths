'use client'
import { useEffect } from 'react'
import { useRoute } from '../lib/router'

// Page transitions with the browser's View Transitions API: the page cross-fades (header and tab bar stay still), and a
// product photo clicked in a card glides into its place on the product page. Browsers without the API, and visitors who
// ask the system for less motion, get the normal instant navigation. Same approach as the next-view-transitions package:
// the transition waits until the new route has rendered (usePageTransitionDone), capped so a slow page never freezes it.

const PHOTO = 'vb-product-photo'
const MAX_WAIT_MS = 600

type ViewTransitionDoc = Document & { startViewTransition?: (update: () => Promise<void>) => { finished: Promise<void>; ready: Promise<void> } }

let finish: (() => void) | null = null
let named: HTMLElement[] = []

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const visible = (el: Element | null): el is HTMLElement => !!el && (el as HTMLElement).offsetParent !== null
function name(el: HTMLElement, value: string) { el.style.setProperty('view-transition-name', value); named.push(el) }
function clearNames() { for (const el of named) el.style.removeProperty('view-transition-name'); named = [] }

/** The photo box of the product card that holds this link, when the link opens a product page. */
export function cardPhotoFor(link: Element): HTMLElement | null {
  if (!link.getAttribute('href')?.startsWith('/product/')) return null
  const box = link.closest('article')?.querySelector(':scope > div')
  return visible(box ?? null) ? box as HTMLElement : null
}

/** Runs `go` (a router push) inside a view transition. `photo`: the card photo that should glide to the product page. */
export function pageTransition(go: () => void, photo: HTMLElement | null = null) {
  const doc = document as ViewTransitionDoc
  if (!doc.startViewTransition || reducedMotion()) { go(); return }
  finish?.() // a click during a running transition: let the earlier one finish now
  clearNames()
  if (photo) name(photo, PHOTO)
  const transition = doc.startViewTransition(() => new Promise<void>((resolve) => {
    const done = () => {
      if (finish !== done) return
      finish = null
      // The product page's main photo takes the name once the old card is gone, so the browser can pair the two.
      if (photo) {
        for (const el of named) el.style.removeProperty('view-transition-name')
        named = []
        const target = [...document.querySelectorAll('[data-vt-photo]')].find(visible)
        if (target) name(target, PHOTO)
      }
      resolve()
    }
    finish = done
    go()
    setTimeout(done, MAX_WAIT_MS)
  }))
  // A second navigation skips the running transition; the browser then rejects `ready`. Nothing to report: the page
  // still navigates normally.
  transition.ready.catch(() => {})
  transition.finished.catch(() => {}).finally(clearNames)
}

/** Mount once (Providers): tells a running transition that the new route has rendered. */
export function usePageTransitionDone() {
  const { key } = useRoute()
  useEffect(() => {
    const done = finish
    if (done) requestAnimationFrame(() => done())
  }, [key])
}
