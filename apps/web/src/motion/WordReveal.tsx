'use client'
import { Fragment, useLayoutEffect, useRef } from 'react'
import { loadGsap, prefersReducedMotion } from './gsap'
import { useDir } from '../i18n'

/**
 * A heading's text, revealed word by word when it scrolls into view (GSAP + ScrollTrigger). The server renders the
 * full text, so it is readable without JavaScript and by screen readers; with reduced motion nothing moves.
 */
export function WordReveal({ text, className = '' }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  // Right-to-left pages reveal the heading as one piece: separate inline-block words are ordered right to left,
  // which reverses an English shop name inside an Arabic heading.
  const rtl = useDir() === 'rtl'
  const words = rtl ? [text] : text.split(/\s+/).filter(Boolean)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || prefersReducedMotion()) return
    const { gsap } = loadGsap()
    const ctx = gsap.context(() => {
      gsap.from(el.querySelectorAll('[data-word]'), {
        yPercent: 110, opacity: 0, duration: 0.7, ease: 'power3.out', stagger: 0.06,
        scrollTrigger: { trigger: el, start: 'top 90%', once: true },
      })
    }, el)
    return () => ctx.revert()
  }, [text, rtl])
  return <span ref={ref} className={className}>
    {words.map((w, i) => <Fragment key={i}>
      <span className="inline-block overflow-hidden pb-[0.12em] -mb-[0.12em] align-bottom"><span data-word className="inline-block">{w}</span></span>
      {i < words.length - 1 ? ' ' : null}
    </Fragment>)}
  </span>
}
