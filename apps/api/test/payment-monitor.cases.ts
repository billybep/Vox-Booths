import { stripeTestCredentialDigest } from '../src/lib/stripe-test-config'
import { beforeEach, expect, mock, test } from 'bun:test'
import { createPaymentMonitor, runPaymentMonitorBatch, validateMonitorPolicy, MONITOR_LEASE_MS } from '../src/lib/payment-monitor'
import { MemoryPaymentMonitorStore } from './helpers/payment-monitor-memory-store'

const store = new MemoryPaymentMonitorStore(), base = Date.parse('2026-11-09T12:00:00Z')
const policy = { warnMinutes: 60, reconcileMinutes: 180, recheckMinutes: 15 }
let providerCalls = 0, notifications = 0, signatureValid = true
const stripeFixture:any={paymentSafetyEnabled:true,stripeSecretKey:'sk_test_m3_fixture',stripeWebhookSecret:'whsec_m3_fixture',checkoutReservationMinutes:60,stripeTestPublishableKey:'pk_test_m3_fixture',stripeTestAccountId:'acct_m3fixture'};stripeFixture.stripeTestCredentialDigest=stripeTestCredentialDigest(stripeFixture)
mock.module('../src/lib/env',()=>({env:stripeFixture}))
mock.module('../src/lib/payment-store', () => ({ paymentStore: store }))
mock.module('../src/lib/db', () => ({ sql: () => { throw new Error('Database access forbidden') }, uid: () => crypto.randomUUID(), audit: async () => {} }))
mock.module('../src/lib/services', () => ({ stripe: async () => { providerCalls++; throw new Error('Provider access forbidden') }, verifyStripeSignature: async () => signatureValid, verifyStripeWebhook: async () => signatureValid ? 'platform' : null }))
mock.module('../src/routes/orders', () => ({ notifyPaid: async () => { throw new Error('Notification must be injected') } }))
globalThis.fetch = (async () => { throw new Error('Network access forbidden') }) as any
const { createStripeWebhookProcessor } = await import('../src/lib/stripe-webhooks')
const { createReservationService, INTERNAL_PAYMENT_KEYS } = await import('../src/lib/checkout-safety')
const { createRefundService } = await import('../src/lib/refunds')
const { createSellerTransferService } = await import('../src/lib/transfers')
const { checkoutState } = await import('@voxbazaar/shared')
const monitor = (extra: Partial<typeof policy> = {}) => createPaymentMonitor(store, { ...policy, ...extra }, () => store.clock)
const snapshot = (id = 'order-a') => store.data.orders.get(id)
function seed(ageMinutes = 180, id = 'order-a') {
  const order = { id, email: 'private-buyer@example.test', access_key: 'private-access-key', created_at: new Date(store.clock-ageMinutes*60_000).toISOString(),
    items_cents: 1000, shipping_cents: 100, tax_cents: 60, total_cents: 1160,
    payment: { provider: 'stripe', status: 'requires_payment', intentId: 'pi_'+id.replaceAll('-','_'), reservationExpiresAt: new Date(store.clock+(ageMinutes<30?60:-30)*60_000).toISOString() } }
  store.data.orders.set(id, order)
  store.data.vendors.set(id+'-vo', { id: id+'-vo', order_id: id, shop_id: 'shop-a', status: 'awaiting_shipment', history: [], items: [{ productId: 'product-a', quantity: 1 }], subtotal_cents: 1000, shipping_cents: 100, tax_cents: 60 })
  store.data.stock.set('product-a', 0)
  return order
}
const webhook = () => createStripeWebhookProcessor(store, async () => signatureValid, async () => { notifications++ }, () => store.clock)
const event = (type: string, id: string, extra: any = {}) => JSON.stringify({ id, type, livemode: false,
  data: { object: { id: 'pi_order_a', metadata: { order_id: 'order-a' }, amount: 1160, amount_received: 1160, currency: 'usd',
    latest_charge: 'ch_offline', status: type.endsWith('.succeeded') ? 'succeeded' : type.endsWith('.canceled') ? 'canceled' : 'requires_payment_method', ...extra } } })
beforeEach(() => { store.reset(); store.clock = base; providerCalls = 0; notifications = 0; signatureValid = true })

test.each([60, 1380, 2880])('stored %i minute future reservation prevents early hold regardless of order age', async remaining => {
  seed(3000); snapshot().payment.reservationExpiresAt=new Date(base+remaining*60_000).toISOString()
  const result=await monitor({warnMinutes:1,reconcileMinutes:30}).run()
  expect(result.counts.reconciliation).toBe(0);expect(snapshot().payment.reconciliationRequired).toBeUndefined()
  expect(result.queue.reconciliationAge).toBe(0);expect(store.data.stock.get('product-a')).toBe(0)
})

test('expiration plus retry allowance is enforced at its exact boundary for long reservations', async()=>{
  seed(1440); snapshot().payment.reservationExpiresAt=new Date(base-29*60_000).toISOString()
  await monitor().run();expect(snapshot().payment.reconciliationRequired).toBeUndefined()
  expect(snapshot().payment.paymentMonitor.nextCheckAtMs).toBe(base+60_000)
  store.clock+=60_000;expect((await monitor().run()).counts.reconciliation).toBe(1)
})

test.each([undefined,'invalid'])('missing or invalid stored expiry %s alerts without a hold',async expiration=>{
  seed();snapshot().payment.reservationExpiresAt=expiration as any
  expect((await monitor().run()).counts.invalid).toBe(1);expect(snapshot().payment.reconciliationRequired).toBeUndefined()
})

test('live expiry retry including processing allowance postpones hold and success still settles normally',async()=>{
  seed(1440)
  const reservations=createReservationService(store,(async()=>({id:'pi_order_a',status:'processing',metadata:{order_id:'order-a'},amount:1160,currency:'usd',livemode:false})) as any,()=>store.clock)
  expect((await reservations.expire(1))[0].action).toBe('payment_in_progress')
  expect(snapshot().payment.expiryNextAttemptAtMs).toBe(base+15*60_000)
  expect((await monitor().run()).counts.reconciliation).toBe(0)
  expect(snapshot().payment.status).toBe('requires_payment');expect(snapshot().payment.reconciliationRequired).toBeUndefined()
  await webhook()(event('payment_intent.succeeded','evt_processing_late'),'signature')
  expect(snapshot().payment.status).toBe('paid');expect(store.data.stock.get('product-a')).toBe(0)
})

test('success at the safe reservation boundary wins over a stale claimed inspection',async()=>{
  seed(1440);snapshot().payment.reservationExpiresAt=new Date(base-30*60_000).toISOString()
  const real=store.claim.bind(store)
  store.claim=async(...args)=>{const claims=await real(...args);await webhook()(event('payment_intent.succeeded','evt_boundary'),'signature');return claims}
  try{expect((await monitor().run()).counts.skipped).toBe(1);expect(snapshot().payment.status).toBe('paid')}
  finally{store.claim=real}
})

test.each(['paid','failed','refunded'])('resolved %s with historical review flag does not degrade restart counts',async status=>{
  seed();snapshot().payment.status=status;snapshot().payment.reconciliationRequired=true;snapshot().payment.refundReconciliationRequired=true
  const summary=await runPaymentMonitorBatch(id=>monitor().run(1,1000,id))
  expect(summary.exitCode).toBe(0);expect((summary.report as any).queue.reviewRequired).toBe(0)
})

test('persisted warning and escalation audits identify order but public report never does',async()=>{
  seed(60);await monitor().run();store.clock+=120*60_000;await monitor().run()
  expect(store.data.audits).toHaveLength(2);for(const audit of store.data.audits)expect(audit).toContain('Order order-a:')
  const summary=await runPaymentMonitorBatch(id=>monitor().run(1,1000,id));expect(JSON.stringify(summary)).not.toContain('order-a')
})

test('a fresh unresolved order only schedules recheck and preserves every financial field', async () => {
  seed(10); const before = structuredClone(snapshot().payment)
  const r = await monitor().run(); expect(r.counts.pending).toBe(1)
  const { paymentMonitor, ...after } = snapshot().payment
  expect(after).toEqual(before); expect(store.data.audits).toHaveLength(0); expect(paymentMonitor.nextCheckAtMs).toBe(base+15*60_000)
})
test('warning boundary persists once across restarts without declaring paid, failed or expired', async () => {
  seed(60); expect((await monitor().run()).counts.warning).toBe(1)
  store.clock += 15*60_000; expect((await monitor().run()).counts.pending).toBe(1)
  expect(store.data.audits).toHaveLength(1); expect(checkoutState(snapshot().payment)).toBe('active'); expect(providerCalls).toBe(0)
})
test('missing webhook escalates at the exact threshold and preserves stock and payment status', async () => {
  seed(); const r = await monitor().run()
  expect(r.counts.reconciliation).toBe(1); expect(snapshot().payment.status).toBe('requires_payment')
  expect(snapshot().payment.stockReleasedAt).toBeUndefined(); expect(checkoutState(snapshot().payment)).toBe('review')
  expect(store.data.stock.get('product-a')).toBe(0); expect(store.data.vendors.get('order-a-vo').status).toBe('awaiting_shipment')
  expect(store.data.refundRows).toHaveLength(0); expect(store.data.operations.size).toBe(0); expect(providerCalls).toBe(0)
  expect((await monitor().run()).counts.selected).toBe(0); expect(store.data.audits).toHaveLength(1)
})
test('a stale unlinked attempt escalates without creating another PaymentIntent', async () => {
  seed(1440); delete (snapshot().payment as any).intentId
  await monitor().run(); expect(snapshot().payment.reconciliationRequired).toBe(true); expect(providerCalls).toBe(0)
})
test('concurrent monitors claim and escalate an order once', async () => {
  seed(); const r = await Promise.all(Array.from({ length: 12 }, () => monitor().run(1)))
  expect(r.reduce((sum, batch) => sum+batch.counts.reconciliation, 0)).toBe(1); expect(store.data.audits).toHaveLength(1)
})
test('an abandoned claim survives process restart and is reclaimed only after its lease', async () => {
  seed(); await store.claim(1, store.clock, MONITOR_LEASE_MS)
  expect((await monitor().run()).counts.selected).toBe(0)
  store.clock += MONITOR_LEASE_MS; expect((await monitor().run()).counts.reconciliation).toBe(1)
})
test('a delayed old worker cannot overwrite its successor after the claim lease expires', async () => {
  seed();const real=store.claim.bind(store);let entered!:()=>void,release!:()=>void,first=true
  const claimed=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r)
  store.claim=async(...args)=>{const claims=await real(...args);if(first){first=false;entered();await hold}return claims}
  const delayed=monitor().run(1);await claimed;store.clock+=MONITOR_LEASE_MS
  try { expect((await monitor().run(1)).counts.reconciliation).toBe(1);release();expect((await delayed).budgetExhausted).toBe(true) }
  finally { release();store.claim=real }
  expect(store.data.audits).toHaveLength(1)
})
test('a superseded claim token cannot make a financial write even within the worker time budget', async () => {
  seed();const real=store.claim.bind(store)
  store.claim=async(...args)=>{const claims=await real(...args);snapshot().payment.paymentMonitor.claimToken=crypto.randomUUID();return claims}
  try{expect((await monitor().run(1)).counts.skipped).toBe(1);expect(snapshot().payment.reconciliationRequired).toBeUndefined()}
  finally{store.claim=real}
})
test('failed persistence rolls back review and recovers with no duplicate audit or stock mutation', async () => {
  seed(); store.failAudit = true
  expect((await monitor().run()).counts.errors).toBe(1); expect(snapshot().payment.reconciliationRequired).toBeUndefined()
  expect((await monitor().run()).counts.selected).toBe(0)
  store.clock += MONITOR_LEASE_MS; expect((await monitor().run()).counts.reconciliation).toBe(1)
  expect(store.data.audits).toHaveLength(1); expect(store.data.stock.get('product-a')).toBe(0)
})
test.each(['total', 'vendor', 'date', 'future', 'intent', 'fulfillment'])('invalid local %s raises an alert without financial state changes', async kind => {
  seed(); if (kind === 'total') snapshot().total_cents = 1
  if (kind === 'vendor') store.data.vendors.clear()
  if (kind === 'date') snapshot().created_at = 'invalid'
  if (kind === 'future') snapshot().created_at = new Date(base+3600_000).toISOString()
  if (kind === 'intent') snapshot().payment.intentId = 'private-client-secret'
  if (kind === 'fulfillment') store.data.vendors.get('order-a-vo').status = 'shipped'
  expect((await monitor().run()).counts.invalid).toBe(1)
  expect(snapshot().payment.reconciliationRequired).toBeUndefined(); expect(snapshot().payment.status).toBe('requires_payment')
  expect(store.data.stock.get('product-a')).toBe(0); expect(providerCalls).toBe(0)
})
test('invalid or crashing oldest rows cannot starve later eligible reservations at batch one', async () => {
  seed(240); snapshot().total_cents = 1; seed(180, 'order-b')
  expect((await monitor().run(1)).counts.invalid).toBe(1)
  expect((await monitor().run(1)).counts.reconciliation).toBe(1)
  expect(snapshot('order-b').payment.reconciliationRequired).toBe(true)
})
test('webhook arriving before inspection settles normally and is not overwritten by a stale claim', async () => {
  seed(); const real = store.claim.bind(store)
  store.claim = async (...args) => { const claims = await real(...args); await webhook()(event('payment_intent.succeeded','evt_before'),'signature'); return claims }
  try { expect((await monitor().run()).counts.skipped).toBe(1); expect(snapshot().payment.status).toBe('paid'); expect(notifications).toBe(1) }
  finally { store.claim = real }
})
test('delayed success before escalation settles, duplicate and reordered failure cannot undo it', async () => {
  seed(90); await monitor().run()
  const process = webhook(), success = event('payment_intent.succeeded','evt_delayed')
  await process(success,'signature'); await process(success,'signature')
  await process(event('payment_intent.payment_failed','evt_older_failure'),'signature')
  await process(event('payment_intent.canceled','evt_older_cancel'),'signature')
  expect(snapshot().payment.status).toBe('paid'); expect(notifications).toBe(1); expect(store.data.stock.get('product-a')).toBe(0)
})
test('delayed success after escalation keeps the review hold and records its charge without auto-fulfillment', async () => {
  seed(); await monitor().run(); const process = webhook(), raw = event('payment_intent.succeeded','evt_late')
  await Promise.all([process(raw,'signature'),process(raw,'signature')])
  expect(snapshot().payment.status).toBe('requires_payment'); expect(snapshot().payment.chargeId).toBe('ch_offline')
  expect(checkoutState(snapshot().payment)).toBe('review'); expect(notifications).toBe(0); expect(store.data.stock.get('product-a')).toBe(0)
})
test('cancellation and reordered events after escalation never release a held reservation', async () => {
  seed(); await monitor().run(); const process = webhook(), raw = event('payment_intent.canceled','evt_cancel_review')
  await process(raw,'signature'); await process(raw,'signature'); await process(event('payment_intent.payment_failed','evt_failed_review'),'signature')
  await process(event('payment_intent.succeeded','evt_paid_review'),'signature')
  expect(store.data.stock.get('product-a')).toBe(0); expect(snapshot().payment.stockReleasedAt).toBeUndefined()
  expect(checkoutState(snapshot().payment)).toBe('review'); expect(store.data.vendors.get('order-a-vo').status).toBe('awaiting_shipment')
})
test('cancellation before escalation releases exactly once and later success is reconciliation-only', async () => {
  seed(90); const process = webhook(), raw = event('payment_intent.canceled','evt_cancel')
  await process(raw,'signature'); await process(raw,'signature'); await monitor().run()
  expect(store.data.stock.get('product-a')).toBe(1)
  await process(event('payment_intent.succeeded','evt_after_cancel'),'signature')
  expect(checkoutState(snapshot().payment)).toBe('review'); expect(store.data.stock.get('product-a')).toBe(1)
})
test('signature, amount, environment and event replay conflicts retain fail-closed handling', async () => {
  seed(); signatureValid = false
  await expect(webhook()(event('payment_intent.succeeded','evt_invalid'),'bad')).rejects.toMatchObject({ code: 'BAD_SIGNATURE' })
  signatureValid = true
  await expect(webhook()(event('payment_intent.succeeded','evt_bad_amount',{ amount: 1 }),'signature')).rejects.toMatchObject({ code: 'PAYMENT_EVENT_MISMATCH' })
  const mode = JSON.parse(event('payment_intent.succeeded','evt_live')); mode.livemode = true
  await expect(webhook()(JSON.stringify(mode),'signature')).rejects.toMatchObject({ code: 'STRIPE_MODE_MISMATCH' })
  await monitor().run(); const process = webhook()
  await process(event('payment_intent.succeeded','evt_conflict'),'signature')
  await expect(process(event('payment_intent.succeeded','evt_conflict',{ amount: 1 }),'signature')).rejects.toMatchObject({ code: 'STRIPE_EVENT_CONFLICT' })
  expect(store.data.stock.get('product-a')).toBe(0)
})
test('expiry and refund entrypoints cannot release or move money after escalation', async () => {
  seed(); await monitor().run()
  const reservations = createReservationService(store, (async () => { providerCalls++; throw new Error('forbidden') }) as any, () => store.clock)
  expect(await reservations.expire(1)).toEqual([])
  await expect(reservations.checkout('order-a')).rejects.toMatchObject({ code: 'PAYMENT_RECONCILIATION_REQUIRED' })
  await expect(createRefundService(store).refund({ orderId: 'order-a', vendorOrderId: 'order-a-vo', kind: 'admin', amountCents: 100, actor: 'test', reason: 'test' })).rejects.toBeDefined()
  await expect(store.transaction(tx => createSellerTransferService(store).enqueue(tx,{...store.data.vendors.get('order-a-vo'),status:'delivered'},snapshot().payment))).rejects.toMatchObject({code:'TRANSFER_REQUIRES_RECONCILIATION'})
  expect(providerCalls).toBe(0); expect(store.data.refundRows).toHaveLength(0); expect(store.data.operations.size).toBe(0)
})
test('timeout errors are counted, budget exhaustion leaves recoverable claims, and payloads never enter summaries', async () => {
  seed(); const tx = store.transaction.bind(store)
  const timed = { ...store, claim: store.claim.bind(store), queue: store.queue.bind(store), transaction: async () => { throw new Error('timeout postgres://private private-access-key client_secret') } }
  expect((await createPaymentMonitor(timed,policy,()=>store.clock).run()).counts.errors).toBe(1)
  store.clock += MONITOR_LEASE_MS
  const real = store.claim.bind(store)
  store.claim = async (...args) => { const claims = await real(...args); store.clock += 101; return claims }
  const result = await monitor().run(1,100); expect(result.budgetExhausted).toBe(true); expect(result.counts.checked).toBe(0)
  store.claim = real; store.transaction = tx
  const summary = await runPaymentMonitorBatch(async () => { throw new Error('postgres://private private-access-key client_secret') })
  expect(summary.exitCode).toBe(1); expect(JSON.stringify(summary)).not.toMatch(/postgres:\/\/|private-access-key|client_secret/)
  expect(INTERNAL_PAYMENT_KEYS).toContain('paymentMonitor')
})
test('persistent review queue keeps alerts degraded across worker restarts', async () => {
  seed(); await monitor().run()
  const summary = await runPaymentMonitorBatch(runId=>monitor().run(1,1000,runId))
  expect(summary.exitCode).toBe(2); expect(summary.report.status).toBe('degraded')
  expect(JSON.stringify(summary)).not.toMatch(/private-buyer|private-access|pi_order|client_secret|order-a/)
})
test('warnings and invalid local state remain visible even when no rows are due on the next run', async () => {
  seed(60); await monitor().run()
  expect((await runPaymentMonitorBatch(runId=>monitor().run(1,1000,runId))).exitCode).toBe(2)
  store.reset(); store.clock=base; seed(10); snapshot().total_cents=1; await monitor().run()
  const summary=await runPaymentMonitorBatch(runId=>monitor().run(1,1000,runId))
  expect(summary.exitCode).toBe(2);expect((summary.report as any).queue.invalidLocalState).toBe(1)
})
test('invalid policy and batch bounds fail before any financial work', async () => {
  expect(()=>validateMonitorPolicy({...policy,reconcileMinutes:60})).toThrow()
  expect(()=>validateMonitorPolicy({...policy,recheckMinutes:0})).toThrow()
  expect(()=>validateMonitorPolicy({warnMinutes:1,reconcileMinutes:29,recheckMinutes:1})).toThrow()
  await expect(monitor().run(0)).rejects.toThrow(); await expect(monitor().run(101)).rejects.toThrow()
  await expect(monitor().run(1,99)).rejects.toThrow(); expect(store.transactions).toBe(0)
})
