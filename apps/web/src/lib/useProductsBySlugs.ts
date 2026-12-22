'use client'
import { useEffect, useState } from 'react'
import { api } from '../api'

/**
 * Current listings for these slugs, in the same order (GET /api/products?ids=…). Slugs that are no longer listed
 * (sold, hidden, removed) are simply left out. An empty list asks for nothing.
 */
export function useProductsBySlugs(slugs: string[]) {
  const key = slugs.join(',')
  const [state, setState] = useState<{ key: string; items: any[]; loading: boolean }>({ key: '', items: [], loading: false })
  useEffect(() => {
    if (!key) { setState({ key, items: [], loading: false }); return }
    let alive = true
    setState((s) => ({ ...s, loading: true }))
    api.catalog.products({ ids: key, limit: Math.min(60, slugs.length) })
      .then((r: { items: any[] }) => {
        if (!alive) return
        const bySlug = new Map(r.items.map((p) => [p.slug, p]))
        setState({ key, items: key.split(',').map((s) => bySlug.get(s)).filter(Boolean), loading: false })
      })
      .catch(() => alive && setState({ key, items: [], loading: false }))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { items: state.key === key ? state.items : [], loading: state.loading || state.key !== key }
}
