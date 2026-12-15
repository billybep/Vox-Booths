// Plain-language wording for API error codes whose server message is written for operators rather than buyers,
// sellers or staff. The status, code and field details are kept, so forms still highlight the right fields.
// Codes come from docs/API_CONTRACT.md (backend fix/backend-security-p0); unknown codes keep the server's message.
type Messages = Record<string, string>

export function explainError(error: any, messages: Messages) {
  const text = error?.code && messages[error.code]
  return text ? { status: error.status, code: error.code, details: error.details, message: text } : error
}

const paymentsOff = (text: string): Messages => ({ PAYMENTS_NOT_CONFIGURED: text, PAYMENT_SAFETY_DISABLED: text })

export const CHECKOUT_ERRORS: Messages = {
  SECURE_CONTEXT_REQUIRED: 'Checkout requires HTTPS or http://localhost. Nothing was submitted.',
  CHECKOUT_RECOVERY_KEY_REQUIRED: 'The original checkout retry key is required. Use the same browser and checkout details.',
  CHECKOUT_RECOVERY_NOT_FOUND: 'No matching checkout was found. Enter the original details or review your bag. No new order was created by this recovery attempt.',
  ...paymentsOff('Checkout isn’t available right now. Your bag is saved. Retry this checkout later to check the existing attempt.'),
  NETWORK_ERROR: 'We could not confirm the checkout response. Check your connection, then retry with the same details to recover your order.',
  PAYMENT_PROVIDER_ERROR: 'Payment setup could not be confirmed. Retry with the same details to check the existing checkout.',
  CHECKOUT_EXPIRED: 'This checkout reservation has ended. Start a new checkout to reserve your items again.',
  IDEMPOTENCY_KEY_REUSED: 'These details do not match the saved checkout. Review your bag and contact details before trying again.',
  RATE_LIMITED: 'Too many checkout attempts. Wait a few minutes, then retry with the same details.',
  PAYMENT_RECONCILIATION_REQUIRED: 'This checkout needs a payment review. Please contact VoxBooths support before starting another order.',
  CHECKOUT_STORAGE_UNAVAILABLE: 'Your browser could not save checkout retry information. Enable site storage and try again.',
  CHECKOUT_BROWSER_UNSUPPORTED: 'Update your browser to use secure checkout, then try again.',
  SHIPPING_RATE_EXPIRED: 'A shipping rate you chose has expired. We loaded fresh rates: review them, then place your order again.',
  SHIPPING_RATE_CHANGED: 'Shipping rates changed with your bag or address. We loaded fresh rates: review them, then place your order again.',
}

// Resume operates on an existing order: payment configuration errors cannot imply that no order exists.
export const CHECKOUT_RESUME_ERRORS: Messages = {
  ...CHECKOUT_ERRORS,
  ...paymentsOff('Payment is temporarily unavailable. Your existing order is saved. Try resuming it later.'),
}

export const PAYOUT_SETUP_ERRORS: Messages = paymentsOff('Payout setup isn’t available yet because payments aren’t switched on for VoxBooths. Nothing was changed. Please try again later.')

export const SELLER_ORDER_ERRORS: Messages = {
  ...paymentsOff('Order updates are unavailable while payments are switched off. Nothing was changed.'),
  PAYMENT_NOT_CONFIRMED: 'This order’s payment hasn’t been confirmed, so it can’t be changed yet.',
  PAYMENT_RECONCILIATION_REQUIRED: 'VoxBooths is reviewing this order’s payment, so it can’t be changed right now.',
  REFUND_IN_PROGRESS: 'A refund for this order is being processed. Refresh in a moment to see the result.',
  REFUND_REQUIRES_RECONCILIATION: 'Stripe didn’t confirm the buyer’s refund, so the order has not been cancelled. VoxBooths will check it with Stripe; until then the order can’t be changed.',
  PAYMENT_PROVIDER_ERROR: 'Stripe couldn’t refund the buyer, so the order has not been cancelled. Try again, or contact VoxBooths support.',
  TRANSFER_REQUIRES_RECONCILIATION: 'This order needs a payment review before it can be completed. Please contact VoxBooths support.',
  PAYOUT_NOT_READY: 'Connect payouts on the Payouts page before marking this order delivered or picked up.',
}

export const ADMIN_REFUND_ERRORS: Messages = {
  ...paymentsOff('Stripe refunds are switched off in this environment. Nothing was refunded.'),
  PAYMENT_NOT_CONFIRMED: 'This order hasn’t been paid, so there is nothing to refund.',
  PAYMENT_RECONCILIATION_REQUIRED: 'This order’s payment needs reconciliation before it can be refunded.',
  REFUND_IN_PROGRESS: 'Another refund for this order is still being processed. Try again in a moment.',
  REFUND_CONFLICT: 'The refundable amount changed while you were working. Close this dialog to see the current amount.',
  REFUND_REQUIRES_RECONCILIATION: 'Stripe didn’t confirm this refund, so nothing was recorded. The order is now flagged for payment reconciliation and can’t be refunded or fulfilled until that’s resolved.',
  PAYMENT_PROVIDER_ERROR: 'Stripe declined this refund, so nothing was refunded. You can try again.',
}
