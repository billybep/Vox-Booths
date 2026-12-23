import { fail } from './http'
import { stripe } from './services'
import { requirePaymentSafety, expectedStripeLivemode } from './payment-policy'
import { paymentStore, type PaymentStore, type PaymentTransaction, type TransferOperation, type TransferState } from './payment-store'
import { assertShopAccess, shopAllows } from './shop-policy'
import { PAYOUT_HOLD_CODE, payoutHeld } from './payout-hold'
import { DISPUTE_HOLD_CODE } from './disputes'

const LEASE_MS = 120_000
/**
 * What the seller is sent for a vendor order: their earnings (payout_cents) less the shipping labels bought for it
 * (label_cost_cents, migration 0022; absent before 0022, so 0). docs/SHIPPO_INTEGRATION_PLAN.md §2.
 */
export function sellerTransferCents(vo: { payout_cents: number; label_cost_cents?: number | null }) {
  const label = vo.label_cost_cents ?? 0
  return Number.isSafeInteger(vo.payout_cents) && Number.isSafeInteger(label) && label >= 0 ? vo.payout_cents - label : NaN
}
const complete = (status: string) => status === 'delivered' || status === 'picked_up'
const idOf = (value: any) => typeof value === 'string' ? value : value?.id
const errorCode = (e: any) => /^[A-Z0-9_]{1,64}$/.test(e?.safeCode || '') ? e.safeCode : 'PROVIDER_OUTCOME_UNCERTAIN'

export function createSellerTransferService(store: PaymentStore = paymentStore, request: typeof stripe = stripe, now = () => Date.now()) {
  async function enqueue(tx: PaymentTransaction, vo: any, payment: any) {
    if (payment?.provider !== 'stripe') return
    requirePaymentSafety()
    if (!complete(vo.status) || payment.status !== 'paid' || payment.reconciliationRequired || payment.refundReconciliationRequired || payment.pendingRefund)
      fail(409, 'TRANSFER_REQUIRES_RECONCILIATION', 'This order needs payment review before a transfer.')
    const existing = await tx.operation(vo.id)
    if (existing) return // Never replace an operation key or frozen financial request.
    if (await tx.refundTotal(vo.id) !== 0) fail(409, 'TRANSFER_REQUIRES_RECONCILIATION', 'Refund allocation must be reviewed before a transfer.')
    const account = await tx.account(vo.shop_id)
    if (!account?.stripe_account_id || !String(account.stripe_account_id).startsWith('acct_') || !String(payment.chargeId || '').startsWith('ch_'))
      fail(409, 'PAYOUT_NOT_READY', 'Connect payouts and confirm the charge before completing this order.')
    assertShopAccess(account.shop_status, 'transfers')
    const amount = sellerTransferCents(vo)
    if (amount === 0 && vo.label_cost_cents > 0) { await tx.audit('system', `No transfer for ${vo.id}: shipping labels used the whole payout`); return }
    if (!Number.isSafeInteger(amount) || amount <= 0) fail(409, 'PAYOUT_NOT_READY', 'The payout amount requires review.')
    const at = new Date(now()).toISOString()
    await tx.insertOperation({ vendor_order_id: vo.id, idempotency_key: `vb-transfer-${expectedStripeLivemode() ? 'live' : 'test'}-${crypto.randomUUID()}`,
      amount_cents: amount, currency: 'USD', destination_account_id: account.stripe_account_id, source_charge_id: payment.chargeId,
      stripe_transfer_id: null, state: 'pending', attempt_count: 0, lease_expires_at: null, last_error_code: null,
      created_at: at, updated_at: at, completed_at: null })
    await tx.audit('system', `Transfer queued for ${vo.id}`)
  }

  async function claim(id: string) {
    const orderId = await store.orderIdForVendor(id)
    if (!orderId) return null
    return store.transaction(async tx => {
      const order = await tx.lockOrder(orderId)
      const vo = await tx.lockVendorOrder(id)
      const op = await tx.operation(id)
      if (!order || !vo || vo.order_id !== orderId || !op || op.state === 'succeeded' || op.state === 'failed') return null
      if (op.state === 'in_flight' && new Date(op.lease_expires_at || 0).getTime() > now()) return null
      if (!op.idempotency_key.startsWith(`vb-transfer-${expectedStripeLivemode() ? 'live' : 'test'}-`)) {
        op.state = 'needs_reconciliation'; op.lease_expires_at = null; op.last_error_code = 'STRIPE_MODE_CHANGED'
        await tx.saveOperation(op); return null
      }
      const mode = op.state === 'pending' && op.attempt_count === 0 ? 'send' : 'reconcile'
      if (mode === 'send') {
        const account = await tx.account(vo.shop_id)
        if (account?.status !== 'active') {
          op.last_error_code = 'CONNECT_NOT_READY'; await tx.saveOperation(op); return null
        } // Pending operation survives incomplete Connect onboarding and yields its queue position.
        if (!shopAllows(account.shop_status, 'transfers')) {
          op.last_error_code = 'SHOP_NOT_ACTIVE'; await tx.saveOperation(op); return null
        } // Held, not failed: it resumes if the shop is reinstated, or Marketplace Admin resolves the order.
        if (tx.payoutHoldUntil && payoutHeld(await tx.payoutHoldUntil(vo.shop_id), now())) {
          op.last_error_code = PAYOUT_HOLD_CODE; await tx.saveOperation(op); return null
        } // New-seller hold: stays pending with its frozen amount; transfer recovery sends it on its first run after the hold ends.
        if (tx.disputeHold && await tx.disputeHold(vo.shop_id)) {
          op.last_error_code = DISPUTE_HOLD_CODE; await tx.saveOperation(op); return null
        } // Chargeback protection: held while the shop has an open or lost dispute; sent once staff resolve it.
        const refunds = await tx.refundTotal(id)
        const valid = complete(vo.status) && order.payment?.status === 'paid' && order.payment.provider === 'stripe' &&
          !order.payment.reconciliationRequired && !order.payment.refundReconciliationRequired && !order.payment.pendingRefund && refunds === 0 &&
          sellerTransferCents(vo) === op.amount_cents && order.payment.chargeId === op.source_charge_id && account.stripe_account_id === op.destination_account_id
        if (!valid) {
          op.state = 'needs_reconciliation'; op.last_error_code = 'ELIGIBILITY_CHANGED'; op.lease_expires_at = null
          await tx.saveOperation(op); await tx.audit('system', `Transfer blocked for ${id}: eligibility changed`); return null
        }
      }
      op.state = 'in_flight'; op.attempt_count += 1; op.lease_expires_at = new Date(now() + LEASE_MS).toISOString(); op.last_error_code = null
      await tx.saveOperation(op)
      return { op, orderId, mode }
    })
  }

  async function finish(op: TransferOperation, state: TransferState, transferId: string | null, code: string | null) {
    const orderId = await store.orderIdForVendor(op.vendor_order_id)
    if (!orderId) return false
    return store.transaction(async tx => {
      await tx.lockOrder(orderId); await tx.lockVendorOrder(op.vendor_order_id)
      const current = await tx.operation(op.vendor_order_id)
      if (!current || current.state !== 'in_flight' || current.attempt_count !== op.attempt_count) return false
      current.state = state; current.stripe_transfer_id = transferId; current.last_error_code = code; current.lease_expires_at = null
      current.completed_at = state === 'succeeded' ? new Date(now()).toISOString() : null
      const saved = await tx.saveOperation(current, op.attempt_count)
      if (saved) await tx.audit('system', `Transfer ${op.vendor_order_id}: ${state}${transferId ? ` (${transferId})` : ''}`)
      return saved
    })
  }
  function matches(t: any, op: TransferOperation, orderId: string) {
    return typeof t?.id === 'string' && t.id.startsWith('tr_') && t.object === 'transfer' && t.amount === op.amount_cents &&
      t.currency === op.currency.toLowerCase() && idOf(t.destination) === op.destination_account_id && idOf(t.source_transaction) === op.source_charge_id &&
      t.transfer_group === orderId && t.metadata?.operation_key === op.idempotency_key && t.metadata?.vendor_order_id === op.vendor_order_id &&
      t.livemode === expectedStripeLivemode() && t.reversed === false && t.amount_reversed === 0
  }
  async function reconcile(op: TransferOperation, orderId: string) {
    const matchesFound: any[] = []; let cursor: string | undefined
    for (let page = 0; page < 4; page++) {
      const list = await request('/transfers', { destination: op.destination_account_id, transfer_group: orderId, limit: 100, starting_after: cursor }, 'GET')
      if (!Array.isArray(list?.data) || typeof list.has_more !== 'boolean') throw { uncertain: true, safeCode: 'INVALID_RECONCILIATION_RESPONSE' }
      for (const transfer of list.data) {
        if (transfer.metadata?.operation_key === op.idempotency_key || transfer.metadata?.vendor_order_id === op.vendor_order_id) {
          if (!matches(transfer, op, orderId)) throw { uncertain: true, safeCode: 'TRANSFER_SNAPSHOT_MISMATCH' }
          matchesFound.push(transfer)
        }
      }
      if (!list.has_more) return matchesFound.length === 1 ? matchesFound[0] : null
      const last = list.data.at(-1)?.id
      if (typeof last !== 'string' || !last.startsWith('tr_') || last === cursor) throw { uncertain: true, safeCode: 'INVALID_RECONCILIATION_CURSOR' }
      cursor = last
    }
    throw { uncertain: true, safeCode: 'RECONCILIATION_INCOMPLETE' }
  }
  async function process(id: string) {
    requirePaymentSafety()
    const work = await claim(id)
    if (!work) return { vendorOrderId: id, action: 'none' }
    const { op, orderId, mode } = work
    try {
      const transfer = mode === 'send'
        ? await request('/transfers', { amount: op.amount_cents, currency: op.currency.toLowerCase(), destination: op.destination_account_id,
            transfer_group: orderId, source_transaction: op.source_charge_id, metadata: { vendor_order_id: id, operation_key: op.idempotency_key } }, 'POST', { idempotencyKey: op.idempotency_key })
        : await reconcile(op, orderId)
      if (!transfer) {
        await finish(op, 'needs_reconciliation', null, 'TRANSFER_NOT_CONFIRMED')
        return { vendorOrderId: id, action: 'needs_reconciliation' }
      }
      if (!matches(transfer, op, orderId)) throw { uncertain: true, safeCode: 'TRANSFER_SNAPSHOT_MISMATCH' }
      if (!await finish(op, 'succeeded', transfer.id, null)) throw { uncertain: true, safeCode: 'TRANSFER_CLAIM_LOST' }
      return { vendorOrderId: id, action: 'succeeded' }
    } catch (e: any) {
      // No automatic POST retry after a request may have reached Stripe, even after key expiry.
      const state = mode === 'send' && e?.uncertain === false ? 'failed' : 'needs_reconciliation'
      try { await finish(op, state, null, errorCode(e)) } catch { /* durable in_flight row is recoverable after lease expiry */ }
      return fail(502, 'TRANSFER_REQUIRES_RECONCILIATION', 'The transfer needs provider reconciliation before another attempt.')
    }
  }
  async function recover(limit = 25) {
    requirePaymentSafety()
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Recovery limit must be between 1 and 100')
    const results: { vendorOrderId: string; action: string }[] = []
    for (const id of await store.recoverable(limit)) {
      try { results.push(await process(id)) } catch { results.push({ vendorOrderId: id, action: 'needs_reconciliation' }) }
    }
    return results
  }
  return { enqueue, process, recover }
}
const service = createSellerTransferService()
export const enqueueSellerTransfer = service.enqueue
export const processSellerTransfer = service.process
export const recoverSellerTransfers = service.recover
