import { AsyncLocalStorage } from 'node:async_hooks'
import type { PaymentStore, PaymentTransaction, TransferOperation, WebhookReceipt } from '../../src/lib/payment-store'

const empty = () => ({ orders: new Map<string, any>(), vendors: new Map<string, any>(), accounts: new Map<string, any>(),
  operations: new Map<string, TransferOperation>(), receipts: new Map<string, WebhookReceipt>(), refunds: new Map<string, number>(),
  stock: new Map<string, number>(), audits: [] as string[], refundRows: [] as any[] })
const copy = <T>(v: T): T => structuredClone(v)

/** Transaction/constraint model only. It is not a PostgreSQL concurrency test. */
export class MemoryPaymentStore implements PaymentStore {
  data = empty()
  clock = Date.now()
  /** New-seller payout hold end per shop (ISO), as SqlPaymentTransaction.payoutHoldUntil would compute it. */
  holds = new Map<string, string>()
  /** Shops with an open or lost chargeback (migration 0024), as SqlPaymentTransaction.disputeHold would report. */
  disputed = new Set<string>()
  depth = 0
  transactions = 0
  failAudit = false
  failSave: ((op: TransferOperation) => boolean) | null = null
  private context = new AsyncLocalStorage<boolean>()
  inTransaction() { return this.context.getStore() === true }
  private tail = Promise.resolve()
  reset() { this.data = empty(); this.clock = Date.now(); this.holds = new Map(); this.disputed = new Set(); this.depth = 0; this.transactions = 0; this.failAudit = false; this.failSave = null; this.tail = Promise.resolve() }
  async transaction<T>(fn: (tx: PaymentTransaction) => Promise<T>): Promise<T> {
    const previous = this.tail; let release!: () => void
    this.tail = new Promise<void>(resolve => { release = resolve }); await previous
    const snapshot = copy(this.data); this.depth++; this.transactions++
    try { return await this.context.run(true, () => fn(this.tx())) } catch (e) { this.data = snapshot; throw e } finally { this.depth--; release() }
  }
  tx(): PaymentTransaction {
    const s = this
    return {
      async lockOrder(id) { return copy(s.data.orders.get(id) || null) },
      async lockVendorOrder(id) { return copy(s.data.vendors.get(id) || null) },
      async vendorOrders(orderId) { return copy([...s.data.vendors.values()].filter(v=>v.order_id===orderId).sort((a,b)=>a.id.localeCompare(b.id))) },
      async account(id) { return copy(s.data.accounts.get(id) || null) },
      async payoutHoldUntil(id) { return s.holds.get(id) ?? null },
      async disputeHold(id) { return s.disputed.has(id) },
      async accountByStripe(id) { return copy([...s.data.accounts.values()].find(a=>a.stripe_account_id===id) || null) },
      async refundTotal(id) { return s.data.refunds.get(id) || 0 },
      async operation(id) { return copy(s.data.operations.get(id) || null) },
      async insertOperation(op) {
        if (!s.data.vendors.has(op.vendor_order_id)) throw new Error('FK violation')
        if (s.data.operations.has(op.vendor_order_id) || [...s.data.operations.values()].some(o=>o.idempotency_key===op.idempotency_key)) throw new Error('Unique operation violation')
        s.data.operations.set(op.vendor_order_id, copy(op))
      },
      async saveOperation(op, expected) {
        if (s.failSave?.(op)) throw new Error('Injected persistence failure')
        const current = s.data.operations.get(op.vendor_order_id)
        if (!current || (expected !== undefined && (current.attempt_count!==expected || current.state!=='in_flight'))) return false
        if ((op.state==='succeeded') !== (op.completed_at!==null) || (op.state==='succeeded' && !op.stripe_transfer_id) || (op.state==='in_flight' && !op.lease_expires_at)) throw new Error('State constraint violation')
        if (op.stripe_transfer_id && [...s.data.operations.values()].some(o=>o.vendor_order_id!==op.vendor_order_id && o.stripe_transfer_id===op.stripe_transfer_id)) throw new Error('Unique transfer violation')
        s.data.operations.set(op.vendor_order_id, copy({ ...current, state:op.state, attempt_count:op.attempt_count, lease_expires_at:op.lease_expires_at,
          last_error_code:op.last_error_code, stripe_transfer_id:op.stripe_transfer_id, completed_at:op.completed_at, updated_at:new Date(s.clock).toISOString() }))
        return true
      },
      async insertReceipt(receipt) { if (s.data.receipts.has(receipt.event_id)) return false; s.data.receipts.set(receipt.event_id,copy(receipt)); return true },
      async receipt(id) { return copy(s.data.receipts.get(id) || null) },
      async receiptOutcome(id,outcome) { s.data.receipts.get(id)!.outcome=outcome },
      async payment(id,payment) { s.data.orders.get(id).payment=copy(payment) },
      async cancelVendorOrder(id,history) { Object.assign(s.data.vendors.get(id),{ status:'cancelled', history:copy(history) }) },
      async setVendorStatus(id,status,history) { Object.assign(s.data.vendors.get(id),{ status, history:copy(history) }) },
      async insertRefund(r) {
        if (!s.data.vendors.has(r.vendor_order_id) || !s.data.orders.has(r.order_id)) throw new Error('FK violation')
        s.data.refunds.set(r.vendor_order_id,(s.data.refunds.get(r.vendor_order_id)||0)+r.amount_cents); s.data.refundRows.push(copy(r))
      },
      async restoreStock(items) { for (const item of items) s.data.stock.set(item.productId,(s.data.stock.get(item.productId)||0)+item.quantity) },
      async updateAccount(id,status) { const a=[...s.data.accounts.values()].find(a=>a.stripe_account_id===id); if(!a)return false; a.status=status; return true },
      async audit(actor,action) { if(s.failAudit){s.failAudit=false;throw new Error('Injected audit failure')} s.data.audits.push(actor+':'+action) },
    }
  }
  async orderIdForVendor(id:string) { return this.data.vendors.get(id)?.order_id || null }
  async pendingRefundOrders(limit:number) { return [...this.data.orders.values()].filter(o=>o.payment?.pendingRefund).slice(0,limit).map(o=>o.id) }
  async expiredReservations(limit:number, minutes:number, at:string) {
    const number=(v:any)=>typeof v==='number'&&Number.isFinite(v)?v:0
    return [...this.data.orders.values()].filter(o=>o.payment?.provider==='stripe'&&o.payment.status==='requires_payment'&&!o.payment.stockReleasedAt&&
      !o.payment.reconciliationRequired&&!o.payment.refundReconciliationRequired&&number(o.payment.expiryNextAttemptAtMs)<=Date.parse(at))
      .sort((a,b)=>(typeof a.payment.expiryLastAttemptAtMs==='number'?number(a.payment.expiryLastAttemptAtMs):new Date(a.created_at).getTime())-
        (typeof b.payment.expiryLastAttemptAtMs==='number'?number(b.payment.expiryLastAttemptAtMs):new Date(b.created_at).getTime())||new Date(a.created_at).getTime()-new Date(b.created_at).getTime()||a.id.localeCompare(b.id))
      .slice(0,limit).map(o=>o.id)
  }
  async recoverable(limit:number) { return [...this.data.operations.values()].filter(o=>['pending','needs_reconciliation'].includes(o.state)||
    (o.state==='in_flight' && new Date(o.lease_expires_at || 0).getTime()<=this.clock)).slice(0,limit).map(o=>o.vendor_order_id) }
}
