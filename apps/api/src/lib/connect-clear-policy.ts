// When Marketplace Admin may clear a stopped seller payout setup (migration 0026, voxbazaar.rearm_connect_operation).
// The database function checks the same rule again under lock; this copy gives the reason in plain words and lets the
// admin list show the button only where it can work.
import type { ConnectOperation } from './connect-policy'

/** HTTP answers after which Stripe has saved nothing: the request failed validation, was not authenticated, not allowed,
 *  or addressed nothing. 409 (idempotency or concurrency), 429 and 5xx are never cleared. */
export const CLEARABLE_HTTP_STATUSES: readonly number[] = [400, 401, 403, 404]

/** Null when the setup may be cleared; otherwise why not. */
export function clearBlock(op: ConnectOperation | null | undefined, payout: { stripe_account_id?: string | null } | null | undefined): string | null {
  if (!op) return 'This shop has no payout setup to clear.'
  if (payout?.stripe_account_id) return 'This shop already has a Stripe account.'
  if (op.linked_account_id || op.candidate_account_id) return 'Stripe returned an account for this setup; it must be checked in Stripe, not cleared.'
  if (op.state !== 'needs_reconciliation' || op.retry_policy !== 'review' || op.claim_token) return 'Only a setup that stopped and waits for review can be cleared.'
  if (op.attempt_count !== 1) return 'This setup was tried more than once, so Stripe may have an account; it must be checked by the database team.'
  if (op.last_request_outcome !== 'response' || op.provider_http_status == null || !CLEARABLE_HTTP_STATUSES.includes(op.provider_http_status))
    return 'Only a setup that Stripe refused (HTTP 400, 401, 403 or 404) can be cleared.'
  return null
}
