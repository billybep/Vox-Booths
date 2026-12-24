// Marketplace Admin › Stripe: seller payout setups (Stripe Connect journal, migration 0012) that stopped and need a
// person, with what Stripe said (migration 0025), and whether Marketplace Admin may clear it (migration 0026,
// lib/connect-clear-policy.ts). Read only: nothing here sends a request or changes a setup.
import { sql as db, type Tx } from './db'
import { connectErrorDetails } from './connect-store'
import { clearBlock } from './connect-clear-policy'

export interface ConnectReview {
  shopId: string; shopName: string; shopSlug: string | null
  state: string; retryPolicy: string; reason: string; lastErrorCode: string | null; providerHttpStatus: number | null
  attempts: number; firstAttemptAt: string | null; updatedAt: string; nextAttemptAt: string | null; accountId: string | null
  providerError: { type: string | null; code: string | null; param: string | null; message: string | null; requestId: string | null } | null
  /** Marketplace Admin may clear it (Stripe refused the one request, nothing was created); `clearBlocked` says why not. */
  clearable: boolean; clearBlocked: string | null
}
export interface ConnectReviewList { available: boolean; errorDetails: boolean; clearAvailable: boolean; reviews: ConnectReview[] }

/** What the stop means, in plain words, from the journal's own code. */
export function reviewReason(code: string | null): string {
  switch (code) {
    case 'PROVIDER_VALIDATION_REVIEW': return 'Stripe refused the request.'
    case 'PROVIDER_CONFIGURATION_REQUIRED': return 'Stripe settings or keys need attention.'
    case 'PROVIDER_REQUEST_REVIEW': return 'Stripe asked not to repeat the request.'
    case 'ACCOUNT_OUTCOME_UNCERTAIN': return 'No answer from Stripe yet; the result must be confirmed.'
    case 'LOCAL_REQUEST_NOT_SENT': return 'The request was not sent.'
    case 'ACCOUNT_ALREADY_ASSOCIATED': return 'The Stripe account is already linked to another shop.'
    case 'CURRENT_ACCOUNT_MISMATCH': case 'ACCOUNT_IDENTITY_MISMATCH': case 'ACCOUNT_RESPONSE_MISMATCH':
      return 'The Stripe account does not match this shop.'
    case 'ACCOUNT_SEARCH_INCOMPLETE': case 'ACCOUNT_SEARCH_INCONSISTENT': case 'ACCOUNT_NOT_UNIQUELY_CONFIRMED': case 'INVALID_ACCOUNT_LIST':
    case 'INVALID_ACCOUNT_CURSOR': case 'ACCOUNT_SEARCH_CLOCK_REVIEW':
      return 'The search for the Stripe account could not finish; check Connected accounts in Stripe.'
    case 'REPLAY_WINDOW_OR_POLICY_REVIEW': return 'The safe retry time has passed; check Connected accounts in Stripe.'
    case null: return 'Older setup that needs review.'
    default: return 'Needs review.'
  }
}

const iso = (v: unknown) => (v == null ? null : new Date(v as any).toISOString())
export function reviewDto(r: any): ConnectReview {
  const details = [r.provider_error_type, r.provider_error_code, r.provider_error_param, r.provider_error_message, r.provider_request_id]
  return {
    shopId: r.shop_id, shopName: r.shop_name ?? r.shop_id, shopSlug: r.shop_slug ?? null,
    state: r.state, retryPolicy: r.retry_policy, reason: reviewReason(r.last_error_code ?? null), lastErrorCode: r.last_error_code ?? null,
    providerHttpStatus: r.provider_http_status ?? null, attempts: Number(r.attempt_count) || 0,
    firstAttemptAt: iso(r.first_attempt_at), updatedAt: iso(r.updated_at)!, nextAttemptAt: iso(r.next_attempt_at),
    accountId: r.linked_account_id ?? r.candidate_account_id ?? null,
    providerError: details.some((v) => v != null) ? { type: details[0] ?? null, code: details[1] ?? null, param: details[2] ?? null, message: details[3] ?? null, requestId: details[4] ?? null } : null,
    ...clearState(r),
  }
}
function clearState(r: any) {
  const blocked = clearBlock({ ...r, attempt_count: Number(r.attempt_count) || 0 }, { stripe_account_id: r.payout_account_id ?? null })
  return { clearable: blocked === null, clearBlocked: blocked }
}

/** Setups that are not linked and either wait for review or stopped after a request. Newest first, at most 100. */
export async function listConnectReviews(sql: Tx = db): Promise<ConnectReviewList> {
  const [t] = await sql`select to_regclass('voxbazaar.connect_account_operations')::text as name`
  if (!t?.name) return { available: false, errorDetails: false, clearAvailable: false, reviews: [] }
  const errorDetails = await connectErrorDetails(sql)
  const [f] = await sql`select to_regprocedure('voxbazaar.rearm_connect_operation(text,text,text,text,text,jsonb,text,text,text)') is not null as present`
  const clearAvailable = f?.present === true
    && (await sql`select has_function_privilege(current_user, 'voxbazaar.rearm_connect_operation(text,text,text,text,text,jsonb,text,text,text)', 'EXECUTE') as ok`)[0]?.ok === true
  const rows = errorDetails
    ? await sql`select o.shop_id, o.state, o.retry_policy, o.last_error_code, o.provider_http_status, o.attempt_count, o.first_attempt_at,
          o.updated_at, o.next_attempt_at, o.linked_account_id, o.candidate_account_id, o.provider_error_type, o.provider_error_code,
          o.provider_error_param, o.provider_error_message, o.provider_request_id, o.last_request_outcome, o.claim_token,
          p.stripe_account_id as payout_account_id, s.name as shop_name, s.slug as shop_slug
        from connect_account_operations o join shops s on s.id = o.shop_id join payout_accounts p on p.shop_id = o.shop_id
        where o.state <> 'linked' and (o.retry_policy = 'review' or o.state in ('needs_reconciliation', 'rejected'))
        order by o.updated_at desc limit 100`
    : await sql`select o.shop_id, o.state, o.retry_policy, o.last_error_code, o.provider_http_status, o.attempt_count, o.first_attempt_at,
          o.updated_at, o.next_attempt_at, o.linked_account_id, o.candidate_account_id, o.last_request_outcome, o.claim_token,
          p.stripe_account_id as payout_account_id, s.name as shop_name, s.slug as shop_slug
        from connect_account_operations o join shops s on s.id = o.shop_id join payout_accounts p on p.shop_id = o.shop_id
        where o.state <> 'linked' and (o.retry_policy = 'review' or o.state in ('needs_reconciliation', 'rejected'))
        order by o.updated_at desc limit 100`
  return { available: true, errorDetails, clearAvailable, reviews: rows.map(reviewDto) }
}
