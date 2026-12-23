// Shippo webhook (docs/SHIPPO_INTEGRATION_PLAN.md §5; runbook docs/SHIPPO_RUNBOOK.md). Registered with Shippo as
// https://<api>/api/webhooks/shippo?token=<SHIPPO_WEBHOOK_TOKEN>. The route only checks the token (constant time),
// stores the event (type and object id; no payload) and answers within Shippo's short window. lib/shippo-tracking.ts
// processes it later, re-fetching the object from Shippo. Without a configured token the route answers 404.
import { createHash, timingSafeEqual } from 'node:crypto'
import { Router, fail } from '../lib/http'
import { webhookTarget, type TrackingStore } from '../lib/shippo-tracking'

export interface ShippoWebhookDeps { token: string | null; store: TrackingStore; newId(prefix: string): string; log(entry: Record<string, unknown>): void }

let cached: Promise<ShippoWebhookDeps> | null = null
const realDeps = (): Promise<ShippoWebhookDeps> => (cached ??= (async () => {
  const [{ sql, uid }, { createTrackingStore }, { readShippoWebhookToken }] = await Promise.all([import('../lib/db'), import('../lib/shippo-tracking'), import('../lib/shippo')])
  return { token: readShippoWebhookToken(), store: createTrackingStore(sql as any), newId: uid, log: (e) => console.error(JSON.stringify(e)) }
})())

const digest = (v: string) => createHash('sha256').update(v).digest()
/** Constant-time comparison of the URL token (hashed first, so lengths never leak). */
export const tokenMatches = (given: string | null, expected: string) => timingSafeEqual(digest(given ?? ''), digest(expected))

export function shippoWebhookRoutes(r: Router, injected?: ShippoWebhookDeps) {
  const deps = () => (injected ? Promise.resolve(injected) : realDeps())
  r.post('/api/webhooks/shippo', async (ctx) => {
    const d = await deps()
    if (!d.token) fail(404, 'NOT_FOUND', 'Not found')
    if (!tokenMatches(ctx.query.get('token'), d.token!)) fail(401, 'UNAUTHENTICATED', 'Invalid webhook token.')
    const target = webhookTarget(ctx.body)
    if (!target) return { received: true, stored: false }
    try {
      const stored = await d.store.insertEvent({ id: d.newId('swe'), dedupe_key: target.dedupeKey, event_type: target.eventType, object_id: target.objectId, authenticated_by: 'url_token' })
      return { received: true, stored }
    } catch (e: any) {
      // Before migration 0022 there is nowhere to store it; reconciliation covers the gap once it is applied.
      if (e?.errno === '42P01' || e?.code === '42P01') { d.log({ event: 'shippo_webhook_unstored', reason: 'feature_unavailable' }); return { received: true, stored: false } }
      throw e
    }
  })
}
