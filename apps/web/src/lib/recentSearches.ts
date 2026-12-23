// The visitor's last header searches, newest first, kept in this browser only. Read in event handlers and effects,
// never during render (no hydration differences).
const STORAGE_NAME = 'voxbazaar-recent-searches-v1'
export const RECENT_SEARCH_MAX = 5

export function readRecentSearches(): string[] {
  try { const v = JSON.parse(localStorage.getItem(STORAGE_NAME) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, RECENT_SEARCH_MAX) : [] } catch { return [] }
}

/** Adds a search to the top (case-insensitive duplicates move up). Empty searches are ignored. */
export function addRecentSearch(query: string): string[] {
  const q = query.trim().slice(0, 60)
  if (!q) return readRecentSearches()
  const list = [q, ...readRecentSearches().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, RECENT_SEARCH_MAX)
  try { localStorage.setItem(STORAGE_NAME, JSON.stringify(list)) } catch {}
  return list
}

export function clearRecentSearches() { try { localStorage.removeItem(STORAGE_NAME) } catch {} }
