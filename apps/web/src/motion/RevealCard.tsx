'use client'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { motion, useInView, useReducedMotion, type Variants } from 'motion/react'

const EASE = [0.2, 0, 0, 1] as const // --vb-ease

/**
 * Card wrapper (Motion): cards below the fold fade and rise in when they scroll into view, staggered by `index`
 * (without it, by the card's position in its list); every card lifts slightly on hover and settles back after.
 * Cards already on screen at load stay put, so nothing flashes, and the server renders them fully visible.
 * With reduced motion there is no entrance and no lift.
 */
export function RevealCard({ children, index, className = '', lift = true }: { children: ReactNode; index?: number; className?: string; lift?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()
  const inView = useInView(ref, { once: true, margin: '0px 0px -8% 0px' })
  const [armed, setArmed] = useState(false)
  const [order, setOrder] = useState(index ?? 0)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || reduce) return
    const r = el.getBoundingClientRect()
    if (!(r.top > window.innerHeight || r.left > window.innerWidth || r.right < 0)) return
    if (index == null) { const item = el.closest('li') ?? el; setOrder(item.parentElement ? Array.prototype.indexOf.call(item.parentElement.children, item) : 0) }
    setArmed(true)
  }, [reduce, index])

  const variants: Variants = {
    hidden: { opacity: 0, y: 28, transition: { duration: 0 } },
    shown: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE, delay: armed ? Math.min(order % 6, 5) * 0.07 : 0 } },
    lifted: { y: -6, transition: { type: 'spring', stiffness: 320, damping: 22 } },
  }
  return <motion.div ref={ref} initial={false} variants={variants} animate={armed && !inView ? 'hidden' : 'shown'}
    whileHover={lift && !reduce ? 'lifted' : undefined} className={'h-full ' + className}>
    {children}
  </motion.div>
}
