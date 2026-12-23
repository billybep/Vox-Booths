// Smarter catalog search without a migration: typo tolerance ("Did you mean"), relevance ordering and type-ahead
// suggestions, all computed in the API from the same live listings the catalog already reads.

/** Lowercase words of 2+ letters/digits. */
export const words = (s: string) => (String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]{2,}/g) || [])

/** Levenshtein distance, stopping early once it exceeds max. */
export function editDistance(a: string, b: string, max = 3) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (cur[j]! < best) best = cur[j]!
    }
    if (best > max) return max + 1
    prev = cur
  }
  return prev[b.length]!
}

const allowed = (w: string) => (w.length <= 4 ? 1 : w.length <= 8 ? 2 : 3)

/**
 * Corrects each query word to the closest vocabulary word (the most frequent on a tie) when it is not already one.
 * Returns the corrected query, or null when nothing changed or a word has no close match.
 */
export function didYouMean(query: string, vocabulary: Map<string, number>): string | null {
  const q = words(query)
  if (!q.length || q.length > 6) return null
  let changed = false
  const out = q.map((w) => {
    if (vocabulary.has(w) || /^\d+$/.test(w)) return w
    let best: string | null = null, bestD = Infinity, bestF = -1
    for (const [v, f] of vocabulary) {
      if (v[0] !== w[0] && w.length < 5) continue
      const d = editDistance(w, v, allowed(w))
      if (d <= allowed(w) && (d < bestD || (d === bestD && f > bestF))) { best = v; bestD = d; bestF = f }
    }
    if (best) changed = true
    return best ?? w
  })
  return changed && out.every((w) => vocabulary.has(w) || /^\d+$/.test(w)) ? out.join(' ') : null
}

export function buildVocabulary(texts: string[]) {
  const v = new Map<string, number>()
  for (const t of texts) for (const w of words(t)) v.set(w, (v.get(w) ?? 0) + 1)
  return v
}

/** Higher is more relevant: whole phrase in the title, then title words, tags, shop name, description. */
export function relevance(item: { title: string; tags?: string[]; shop?: { name?: string }; description?: string }, query: string) {
  const q = words(query), title = String(item.title || '').toLowerCase(), titleWords = new Set(words(item.title))
  const tags = new Set((item.tags || []).flatMap(words)), shop = new Set(words(item.shop?.name || '')), desc = new Set(words(item.description || ''))
  let score = title.includes(q.join(' ')) && q.length ? 10 : 0
  if (title.startsWith(q[0] || '\u0000')) score += 3
  for (const w of q) {
    if (titleWords.has(w)) score += 5; else if ([...titleWords].some((t) => t.startsWith(w))) score += 3
    if (tags.has(w)) score += 3
    if (shop.has(w)) score += 2
    if (desc.has(w)) score += 1
  }
  return score
}
