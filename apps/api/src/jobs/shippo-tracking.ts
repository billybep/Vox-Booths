// Explicit operator command: processes stored Shippo webhook events and runs the tracking reconciliation once.
// The API does the same every minute when Shippo is configured (lib/tracking-worker.ts).
if (!process.argv.includes('--run')) {
  console.log('Usage: bun src/jobs/shippo-tracking.ts --run. Requires SHIPPO_API_TOKEN and approved DB access.')
} else {
  const [{ sql }, shippo, { trackingDeps }, { processShippoEvents, reconcileShipments }] = await Promise.all([
    import('../lib/db'), import('../lib/shippo'), import('../lib/tracking-worker'), import('../lib/shippo-tracking'),
  ])
  const config = shippo.readShippo()
  if (!config) throw new Error('SHIPPO_API_TOKEN is not set')
  const deps = await trackingDeps(sql, shippo.createShippoClient(config))
  console.log(JSON.stringify({ events: await processShippoEvents(deps, 100), reconcile: await reconcileShipments(deps, 100) }))
  process.exit(0)
}
export {}
