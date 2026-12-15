// One place registers ScrollTrigger, so every caller gets the same gsap instance (GSAP is free for commercial use).
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

let registered = false
export function loadGsap() {
  if (!registered && typeof window !== 'undefined') { gsap.registerPlugin(ScrollTrigger); registered = true }
  return { gsap, ScrollTrigger }
}

/** True when the visitor asked the system for less motion; every animation here is skipped then. */
export const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
