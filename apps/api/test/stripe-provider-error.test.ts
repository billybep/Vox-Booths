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
      request_parameters: { contact_email: 'seller@example.test' } })
    expect(d).toEqual({ shopId: 'shp_1', shopName: 'Vain Luxuries', shopSlug: 'vain', state: 'needs_reconciliation', retryPolicy: 'review', reason: 'Stripe refused the request.',
      lastErrorCode: 'PROVIDER_VALIDATION_REVIEW', providerHttpStatus: 400, attempts: 1, firstAttemptAt: at.toISOString(), updatedAt: at.toISOString(), nextAttemptAt: null,
      accountId: null, providerError: { type: null, code: null, param: null, message: 'Stripe no longer recommends Accounts v1.', requestId: 'req_6kaZm6zEJ3w31E' } })
    expect(JSON.stringify(d)).not.toContain('seller@example.test')
    expect(reviewDto({ shop_id: 'shp_2', state: 'rejected', retry_policy: 'review', updated_at: at }).providerError).toBeNull()
  })
})
