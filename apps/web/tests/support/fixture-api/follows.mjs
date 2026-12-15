// TEST FIXTURE ONLY: follow a maker and Bazaar Day reminders in the response shapes of apps/api/src/routes/follows.ts
// (migration 0018). State is per signed-in account email and is cleared by resetFollows().
import { publicBazaarDay } from './bazaar-days.mjs'

const ok = (data, meta = {}) => [200, { data, meta }]
const fail = (status, code, message) => [status, { error: { code, message } }]
let follows = new Set(), reminders = new Set()
export function resetFollows() { follows = new Set(); reminders = new Set() }

/** findShop(slug) returns an approved shop ({ id, slug, name, city, state, logo }) or null. */
export function handleFollows(method, url, user, findShop) {
  const p = url.pathname
  const unauth = () => fail(401, 'UNAUTHENTICATED', 'Please sign in to continue.')
  const followers = (slug) => [...follows].filter((k) => k.endsWith('|' + slug)).length
  const followState = (slug) => ({ following: !!user && follows.has(`${user.email}|${slug}`), followers: followers(slug) })
  let m
  if ((m = p.match(/^\/api\/shops\/([^/]+)\/follow$/))) {
    const shop = findShop(decodeURIComponent(m[1]))
    if (!shop) return fail(404, 'NOT_FOUND', 'Shop not found')
    if (method === 'GET') return ok(followState(shop.slug))
    if (!user) return unauth()
    if (method === 'PUT') follows.add(`${user.email}|${shop.slug}`)
    else if (method === 'DELETE') follows.delete(`${user.email}|${shop.slug}`)
    else return null
    return ok(followState(shop.slug))
  }
  if (p === '/api/me/following' && method === 'GET') {
    if (!user) return unauth()
    const list = [...follows].filter((k) => k.startsWith(user.email + '|')).reverse().map((k) => findShop(k.split('|')[1])).filter(Boolean)
      .map((s) => ({ shop: { id: s.id, slug: s.slug, name: s.name, city: s.city, state: s.state, logo: s.logo || null }, followedAt: new Date().toISOString(),
        openNow: false, hoursToday: null, opensNext: null, nextBazaarDay: null }))
    return ok(list, { total: list.length })
  }
  if ((m = p.match(/^\/api\/bazaar-days\/([^/]+)\/reminder$/))) {
    if (!user) return unauth()
    const day = publicBazaarDay(decodeURIComponent(m[1]))
    if (!day) return fail(404, 'NOT_FOUND', 'Bazaar Day not found')
    const key = `${user.email}|${day.id}`
    if (method === 'GET') return ok({ reminded: reminders.has(key) })
    if (method === 'PUT') {
      if (day.status !== 'published') return fail(409, 'BAZAAR_DAY_CANCELLED', 'This Bazaar Day was cancelled.')
      if (day.phase !== 'upcoming') return fail(409, 'BAZAAR_DAY_STARTED', 'This Bazaar Day has already started.')
      reminders.add(key); return ok({ reminded: true })
    }
    if (method === 'DELETE') { reminders.delete(key); return ok({ reminded: false }) }
    return null
  }
  if (p === '/api/me/reminders' && method === 'GET') {
    if (!user) return unauth()
    const list = [...reminders].filter((k) => k.startsWith(user.email + '|')).map((k) => publicBazaarDay(k.split('|')[1])).filter((d) => d && d.phase !== 'ended')
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
      .map(({ id, slug, name, theme, startsAt, endsAt, timeZone, status, phase }) => ({ id, slug, name, theme, startsAt, endsAt, timeZone, status, phase }))
    return ok(list, { total: list.length })
  }
  return null
}
