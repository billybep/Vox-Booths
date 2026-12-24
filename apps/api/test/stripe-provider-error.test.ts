// What Stripe said when it refused a request (lib/stripe-provider-error.ts): kept as evidence for Marketplace Admin.
import { describe, expect, test } from 'bun:test'
import { providerError } from '../src/lib/stripe-provider-error'
import { reviewDto, reviewReason } from '../src/lib/connect-reviews'

describe('Stripe error details', () => {
  test('keeps type, code, param, message and the request id', () => {
    expect(providerError({ error: { type: 'invalid_request_error', code: 'parameter_missing', param: 'individual[address][line1]', message: 'Missing required param.' } }, 'req_ABC123'))
      .toEqual({ type: 'invalid_request_error', code: 'parameter_missing', param: 'individual[address][line1]', message: 'Missing required param.', requestId: 'req_ABC123' })
  })
  test('removes key-like text and control characters, and cuts the message to 500 characters', () => {
    const e = providerError({ error: { message: 'Invalid API Key provided: sk_live_********************abcd\u0000 and rk_test_ZZ9 whsec_abc\n\tend' } }, null)!
    expect(e.message).toBe('Invalid API Key provided: [redacted] and [redacted] [redacted] end')
    expect(Array.from(providerError({ error: { message: '€'.repeat(800) } }, null)!.message!)).toHaveLength(500)
  })
  test('drops fields that do not have Stripe\'s shape', () => {
    expect(providerError({ error: { type: 'Bad Type', code: 'x'.repeat(81), param: 'a b', message: '   ' } }, 'abc')).toBeNull()
    expect(providerError({ error: { code: 'resource_missing' } }, 'not-a-request-id')).toEqual({ type: null, code: 'resource_missing', param: null, message: null, requestId: null })
  })
  test('nothing usable gives null', () => {
    expect(providerError(null, null)).toBeNull()
    expect(providerError({ ok: true }, undefined)).toBeNull()
    expect(providerError('text', 'req_1')).toEqual({ type: null, code: null, param: null, message: null, requestId: 'req_1' })
  })
})

describe('Marketplace Admin review list', () => {
  test('plain reasons for the journal codes', () => {
    expect(reviewReason('PROVIDER_VALIDATION_REVIEW')).toBe('Stripe refused the request.')
    expect(reviewReason('ACCOUNT_SEARCH_INCOMPLETE')).toContain('Connected accounts in Stripe')
    expect(reviewReason(null)).toBe('Older setup that needs review.')
    expect(reviewReason('SOMETHING_NEW')).toBe('Needs review.')
  })
  test('a row becomes the admin DTO; the request itself is never included', () => {
    const at = new Date('2026-12-24T01:00:00Z')
    const d = reviewDto({ shop_id: 'shp_1', shop_name: 'Vain Luxuries', shop_slug: 'vain', state: 'needs_reconciliation', retry_policy: 'review',
      last_error_code: 'PROVIDER_VALIDATION_REVIEW', provider_http_status: 400, attempt_count: 1, first_attempt_at: at, updated_at: at, next_attempt_at: null,
      linked_account_id: null, candidate_account_id: null, provider_error_message: 'Stripe no longer recommends Accounts v1.', provider_request_id: 'req_6kaZm6zEJ3w31E',
      request_parameters: { contact_email: 'seller@example.test' }, last_request_outcome: 'response', claim_token: null, payout_account_id: null })
    expect(d).toEqual({ shopId: 'shp_1', shopName: 'Vain Luxuries', shopSlug: 'vain', state: 'needs_reconciliation', retryPolicy: 'review', reason: 'Stripe refused the request.',
      lastErrorCode: 'PROVIDER_VALIDATION_REVIEW', providerHttpStatus: 400, attempts: 1, firstAttemptAt: at.toISOString(), updatedAt: at.toISOString(), nextAttemptAt: null,
      accountId: null, providerError: { type: null, code: null, param: null, message: 'Stripe no longer recommends Accounts v1.', requestId: 'req_6kaZm6zEJ3w31E' },
      clearable: true, clearBlocked: null })
    expect(JSON.stringify(d)).not.toContain('seller@example.test')
    expect(reviewDto({ shop_id: 'shp_2', state: 'rejected', retry_policy: 'review', updated_at: at }).providerError).toBeNull()
  })
  test('only a setup Stripe refused on its one attempt, with no account seen, can be cleared', () => {
    const at = new Date('2026-12-24T01:00:00Z')
    const base = { shop_id: 'shp_1', state: 'needs_reconciliation', retry_policy: 'review', attempt_count: 1, last_request_outcome: 'response', provider_http_status: 400,
      linked_account_id: null, candidate_account_id: null, claim_token: null, payout_account_id: null, updated_at: at }
    expect(reviewDto(base).clearable).toBe(true)
    for (const status of [401, 403, 404]) expect(reviewDto({ ...base, provider_http_status: status }).clearable).toBe(true)
    const blocked = (patch: any) => reviewDto({ ...base, ...patch }).clearBlocked
    expect(blocked({ provider_http_status: 409 })).toContain('HTTP 400, 401, 403 or 404')
    expect(blocked({ provider_http_status: 503 })).toContain('HTTP 400, 401, 403 or 404')
    expect(blocked({ last_request_outcome: 'unknown', provider_http_status: null })).toContain('Stripe refused')
    expect(blocked({ attempt_count: 2 })).toContain('more than once')
    expect(blocked({ candidate_account_id: 'acct_1' })).toContain('Stripe returned an account')
    expect(blocked({ payout_account_id: 'acct_1' })).toBe('This shop already has a Stripe account.')
    expect(blocked({ state: 'rejected' })).toContain('waits for review')
    expect(blocked({ retry_policy: 'replay' })).toContain('waits for review')
  })
})
