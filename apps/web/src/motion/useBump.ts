'use client'
import { useEffect, useRef, useState } from 'react'

/**
 * A number that goes up by one each time `value` grows after `ready` (for example the bag count once it has loaded
 * from storage). Use it as a React `key` to replay a one-off CSS animation, and as a flag (0 = never bumped).
 * Loading the saved bag on arrival or removing items never bumps.
 */
export function useBump(value: number, ready = true) {
  const previous = useRef<number | null>(null)
  const [bump, setBump] = useState(0)
  useEffect(() => {
    if (!ready) return
    if (previous.current !== null && value > previous.current) setBump((b) => b + 1)
    previous.current = value
  }, [value, ready])
  return bump
}
