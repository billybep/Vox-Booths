import { sql, audit, type Tx } from './db'
import { adjustStock } from './inventory'
import { payoutHoldUntil, readPayoutHold } from './payout-hold'

export type TransferState = 'pending' | 'in_flight' | 'succeeded' | 'failed' | 'needs_reconciliation'
export interface TransferOperation {
  vendor_order_id: string; idempotency_key: string; amount_cents: number; currency: string
  destination_account_id: string; source_charge_id: string; stripe_transfer_id: string | null
  state: TransferState; attempt_count: number; lease_expires_at: string | Date | null
  last_error_code: string | null; created_at: string | Date; updated_at: string | Date; completed_at: string | Date | null
}
export interface WebhookReceipt {
  event_id: string; event_type: string; object_id: string; stripe_account_id: string | null
  livemode: boolean; payload_sha256: string; outcome: 'processed' | 'ignored'
}
export interface PaymentTransaction {
  lockOrder(id: string): Promise<any | null>
  lockVendorOrder(id: string): Promise<any | null>
  vendorOrders(orderId: string): Promise<any[]>
  account(shopId: string): Promise<any | null>
  accountByStripe(id: string): Promise<any | null>
  refundTotal(vendorOrderId: string): Promise<number>
  operation(id: string): Promise<TransferOperation | null>
  insertOperation(operation: TransferOperation): Promise<void>
  saveOperation(operation: TransferOperation, expectedAttempt?: number): Promise<boolean>
  insertReceipt(receipt: WebhookReceipt): Promise<boolean>
  receipt(id: string): Promise<WebhookReceipt | null>
  receiptOutcome(id: string, outcome: 'processed' | 'ignored'): Promise<void>
  payment(orderId: string, payment: any): Promise<void>
  cancelVendorOrder(id: string, history: any[]): Promise<void>
  setVendorStatus(id: string, status: string, history: any[]): Promise<void>
  insertRefund(refund: RefundRow): Promise<void>
  restoreStock(items: any[]): Promise<void>
  updateAccount(id: string, status: string): Promise<boolean>
  /** New-seller payout hold: when this shop's transfers may be sent (ISO), or null for no hold. Optional for test stores. */
  payoutHoldUntil?(shopId: string): Promise<string | null>
  /** Chargeback protection (migration 0024): true while the shop has an open or lost dispute. Optional for test stores. */
  disputeHold?(shopId: string): Promise<boolean>
  audit(actor: string, action: string): Promise<void>
}
export interface RefundRow { id: string; order_id: string; vendor_order_id: string; amount_cents: number; reason: string; actor: string; provider_ref: string }
export interface PaymentStore {
  transaction<T>(fn: (tx: PaymentTransaction) => Promise<T>): Promise<T>
  orderIdForVendor(id: string): Promise<string | null>
  recoverable(limit: number): Promise<string[]>
  pendingRefundOrders(limit: number): Promise<string[]>
  /** Due expiry evaluations, including unscheduled legacy rows. The service validates dates under the row lock. */
  expiredReservations(limit: number, minutes: number, at: string): Promise<string[]>
}

/** Lock order for all financial writers: parent order, vendor order(s), operation. */
export class SqlPaymentTransaction implements PaymentTransaction {
  constructor(private raw: Tx) {}
  async disputeHold(shopId: string) {
    // Savepoint: before 0024 the table is missing, and that must not abort the surrounding transfer transaction.
    try {
      return await (this.raw as any).savepoint(async (sp: Tx) => {
        const [r] = await sp`select 1 from seller_disputes where shop_id = ${shopId} and status in ('open', 'lost') limit 1`
        return !!r
      })
    } catch (e: any) { if (e?.errno === '42P01' || e?.code === '42P01') return false; throw e }
  }
  async payoutHoldUntil(shopId: string) {
    const [s] = await this.raw`select value from settings where key = 'payoutHold'`
    const setting = readPayoutHold(s?.value)
    if (!setting.enabled) return null
    const [f] = await this.raw`select min(vo.created_at) as first from vendor_orders vo join orders o on o.id = vo.order_id
      where vo.shop_id = ${shopId} and o.payment->>'status' = 'paid'`
    return payoutHoldUntil(f?.first ?? null, setting)
  }
  async lockOrder(id: string) { const [r] = await this.raw`select * from orders where id = ${id} for update`; return r || null }
  async lockVendorOrder(id: string) { const [r] = await this.raw`select * from vendor_orders where id = ${id} for update`; return r || null }
  async vendorOrders(orderId: string) { return [...await this.raw`select * from vendor_orders where order_id = ${orderId} order by id for update`] }
  // The shop row is share-locked too, so a suspension cannot interleave with queueing or sending a transfer.
  async account(shopId: string) { const [r] = await this.raw`select pa.*, s.status as shop_status from payout_accounts pa join shops s on s.id = pa.shop_id where pa.shop_id = ${shopId} for share`; return r || null }
  async accountByStripe(id: string) { const [r] = await this.raw`select * from payout_accounts where stripe_account_id = ${id} for update`; return r || null }
  async refundTotal(id: string) { const [r] = await this.raw`select coalesce(sum(amount_cents),0) as total from refunds where vendor_order_id = ${id}`; return Number(r.total) }
  async operation(id: string) { const [r] = await this.raw`select * from seller_transfer_operations where vendor_order_id = ${id} for update`; return (r || null) as TransferOperation | null }
  async insertOperation(o: TransferOperation) {
    await this.raw`insert into seller_transfer_operations (vendor_order_id, idempotency_key, amount_cents, currency, destination_account_id, source_charge_id)
      values (${o.vendor_order_id}, ${o.idempotency_key}, ${o.amount_cents}, ${o.currency}, ${o.destination_account_id}, ${o.source_charge_id})`
  }
  async saveOperation(o: TransferOperation, expectedAttempt?: number) {
    const condition = expectedAttempt === undefined ? this.raw`` : this.raw`and attempt_count = ${expectedAttempt} and state = 'in_flight'`
    const rows = await this.raw`update seller_transfer_operations set state = ${o.state}, attempt_count = ${o.attempt_count},
      lease_expires_at = ${o.lease_expires_at}, last_error_code = ${o.last_error_code}, stripe_transfer_id = ${o.stripe_transfer_id},
      completed_at = ${o.completed_at}, updated_at = now() where vendor_order_id = ${o.vendor_order_id} ${condition} returning vendor_order_id`
    return rows.length === 1
  }
  async insertReceipt(r: WebhookReceipt) {
    const rows = await this.raw`insert into stripe_webhook_events (event_id, event_type, object_id, stripe_account_id, livemode, payload_sha256, outcome)
      values (${r.event_id}, ${r.event_type}, ${r.object_id}, ${r.stripe_account_id}, ${r.livemode}, ${r.payload_sha256}, ${r.outcome})
      on conflict (event_id) do nothing returning event_id`
    return rows.length === 1
  }
  async receipt(id: string) { const [r] = await this.raw`select * from stripe_webhook_events where event_id = ${id}`; return (r || null) as WebhookReceipt | null }
  async receiptOutcome(id: string, outcome: string) { await this.raw`update stripe_webhook_events set outcome = ${outcome} where event_id = ${id}` }
  async payment(id: string, payment: any) { await this.raw`update orders set payment = ${payment} where id = ${id}` }
  async cancelVendorOrder(id: string, history: any[]) { await this.raw`update vendor_orders set status = 'cancelled', history = ${history} where id = ${id}` }
  async setVendorStatus(id: string, status: string, history: any[]) { await this.raw`update vendor_orders set status = ${status}, history = ${history} where id = ${id}` }
  async insertRefund(r: RefundRow) {
    await this.raw`insert into refunds (id, order_id, vendor_order_id, amount_cents, reason, actor, provider_ref)
      values (${r.id}, ${r.order_id}, ${r.vendor_order_id}, ${r.amount_cents}, ${r.reason}, ${r.actor}, ${r.provider_ref})`
  }
  async restoreStock(items: any[]) { await adjustStock(this.raw, items, 1) }
  async updateAccount(id: string, status: string) { const rows = await this.raw`update payout_accounts set status = ${status} where stripe_account_id = ${id} returning shop_id`; return rows.length > 0 }
  async audit(actor: string, action: string) { await audit(actor, action, this.raw) }
}
export const paymentStore: PaymentStore = {
  transaction: fn => sql.begin(tx => fn(new SqlPaymentTransaction(tx))),
  async orderIdForVendor(id) { const [r] = await sql`select order_id from vendor_orders where id = ${id}`; return r?.order_id || null },
  async recoverable(limit) {
    const rows = await sql`select vendor_order_id from seller_transfer_operations
      where state in ('pending','needs_reconciliation') or (state = 'in_flight' and lease_expires_at <= now())
      order by updated_at, vendor_order_id limit ${limit}`
    return rows.map((r: any) => r.vendor_order_id)
  },
  async pendingRefundOrders(limit) {
    const rows = await sql`select id from orders where payment->'pendingRefund' is not null order by created_at limit ${limit}`
    return rows.map((r: any) => r.id)
  },
  async expiredReservations(limit, minutes, at) {
    const rows = await sql`select id from orders
      where payment->>'provider' = 'stripe' and payment->>'status' = 'requires_payment'
        and (payment->'stockReleasedAt' is null or payment->'stockReleasedAt' = 'null'::jsonb)
        and (payment->'reconciliationRequired' is null or payment->'reconciliationRequired' in ('null'::jsonb, 'false'::jsonb))
        and (payment->'refundReconciliationRequired' is null or payment->'refundReconciliationRequired' in ('null'::jsonb, 'false'::jsonb))
        and (case when jsonb_typeof(payment->'expiryNextAttemptAtMs') = 'number'
          then (payment->>'expiryNextAttemptAtMs')::numeric else 0 end) <= ${Date.parse(at)}::numeric
      order by (case when jsonb_typeof(payment->'expiryLastAttemptAtMs') = 'number'
          then (payment->>'expiryLastAttemptAtMs')::numeric else extract(epoch from created_at) * 1000 end), created_at, id limit ${limit}`
    return rows.map((r: any) => r.id)
  },
}
