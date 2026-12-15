'use client'
import { useEffect } from 'react'
import Lenis from 'lenis'
import { loadGsap, prefersReducedMotion } from './gsap'

/**
 * Lenis smooth scrolling for the storefront, driven by GSAP's ticker so ScrollTrigger animations stay in step.
 * Off with reduced motion, and on touch-first devices (phones, tablets): Lenis leaves touch scrolling native there
 * anyway, and its touch listeners would only sit in the way of swipe gestures such as the hero photo carousel. Nested scroll areas (menus, dialogs, filter sheets) keep native scrolling, and Lenis
 * stops while a dialog or the mobile menu locks the page (they set body overflow: hidden).
 */
export function SmoothScroll() {
  useEffect(() => {
    if (prefersReducedMotion() || window.matchMedia('(hover: none) and (pointer: coarse)').matches) return
    const { gsap, ScrollTrigger } = loadGsap()
    const lenis = new Lenis({ duration: 1.1, allowNestedScroll: true, stopInertiaOnNavigate: true, autoRaf: false })
    lenis.on('scroll', ScrollTrigger.update)
    const tick = (time: number) => lenis.raf(time * 1000)
    gsap.ticker.add(tick)
    gsap.ticker.lagSmoothing(0)

    const syncLock = () => { if (document.body.style.overflow === 'hidden') lenis.stop(); else lenis.start() }
    const lock = new MutationObserver(syncLock)
    lock.observe(document.body, { attributes: true, attributeFilter: ['style'] })

    // Sections load their data after the first paint; re-measure trigger positions when the page height changes.
    let timer: ReturnType<typeof setTimeout> | undefined
    const resize = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => ScrollTrigger.refresh(), 150) })
    resize.observe(document.body)

    return () => { clearTimeout(timer); resize.disconnect(); lock.disconnect(); gsap.ticker.remove(tick); lenis.destroy() }
  }, [])
  return null
}
