'use client'
// Recently viewed products: the slugs of the last product pages this browser opened, newest first. Only slugs are kept;
// titles and prices always come fresh from the API (useProductsBySlugs), so nothing shown can be stale.
// Read after mount (not during the first render) so server and client HTML match, like the bag and saved items.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export const RECENT_STORAGE_NAME = 'voxbazaar-recent-v1'
export const RECENT_MAX = 12
interface RecentValue { ready: boolean; slugs: string[]; record: (slug: string) => void; clear: () => void }
const RecentContext = createContext<RecentValue | null>(null)

export function RecentProvider({ children }: { children: ReactNode }) {
  const [slugs, setSlugs] = useState<string[]>([])
  const [ready, setReady] = useState(false)
  useEffect(() => {
    try { const v = JSON.parse(localStorage.getItem(RECENT_STORAGE_NAME) || '[]'); if (Array.isArray(v)) setSlugs(v.filter((s) => typeof s === 'string').slice(0, RECENT_MAX)) } catch {}
    setReady(true)
  }, [])
  useEffect(() => { if (ready) try { localStorage.setItem(RECENT_STORAGE_NAME, JSON.stringify(slugs)) } catch {} }, [slugs, ready])
  const record = useCallback((slug: string) => setSlugs((list) => (list[0] === slug ? list : [slug, ...list.filter((s) => s !== slug)].slice(0, RECENT_MAX))), [])
  const clear = useCallback(() => setSlugs([]), [])
  const value = useMemo(() => ({ ready, slugs, record, clear }), [ready, slugs, record, clear])
  return <RecentContext.Provider value={value}>{children}</RecentContext.Provider>
}

export const useRecent = () => {
  const ctx = useContext(RecentContext)
  if (!ctx) throw new Error('RecentProvider is missing')
  return ctx
}
