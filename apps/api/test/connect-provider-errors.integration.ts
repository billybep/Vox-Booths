// Migration 0025 (Stripe's error details on the Connect journal) with lib/connect-store.ts and lib/connect-reviews.ts,
// against a DISPOSABLE cluster as vb_app with the app's own search_path, like the deployed API.
// VBX_PHASE=before: the cluster has 0001-0024 (the API must work without the columns). VBX_PHASE=after: 0025 is applied.
// Runs ONLY on the cluster that docs/database/audit/tools/verify-connect-provider-errors.sh creates. Not discovered by `bun test`.
import { SQL } from 'bun'
import { createConnectStore, connectErrorDetails, resetConnectErrorDetailsCache } from '../src/lib/connect-store'
import { listConnectReviews } from '../src/lib/connect-reviews'
import { connectHash, connectKey, connectParams, setProviderError, type ConnectOperation } from '../src/lib/connect-policy'

const port = Number(process.env.VBX_EV_PORT), socket = process.env.VBX_EV_SOCKET!, appPw = process.env.VBX_EV_APP_PASSWORD!, phase = process.env.VBX_PHASE
if (phase !== 'before' && phase !== 'after') throw new Error('VBX_PHASE must be before or after')
const su = new SQL({ path: socket + '/.s.PGSQL.' + port, username: 'supabase_admin', database: 'postgres', max: 2 })
const app = new SQL({ hostname: '127.0.0.1', port, username: 'vb_app', password: appPw, database: 'postgres', max: 4, tls: false,
  connection: { search_path: 'pg_catalog,voxbazaar,pg_temp', application_name: 'voxbazaar-api-test' } })
let passed = 0, failed = 0
const check = (name: string, cond: boolean, info: unknown = '') => { if (cond) { passed++; console.log('PASS ' + name) } else { failed++; console.log('FAIL ' + name + ' :: ' + JSON.stringify(info)) } }
const err = async (fn: () => Promise<unknown>) => { try { await fn(); return 'ok' } catch (e: any) { return `${e?.errno ?? e?.code} ${String(e?.message ?? '')}` } }

const [{ cluster }] = await su`select current_setting('cluster_name') as cluster`
if (cluster !== 'vbx-connect-errors-verify') throw new Error('not the disposable connect-errors-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v + ' :: phase ' + phase)

// Fixtures (superuser): one approved shop with a payout row, per phase.
const H = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo', shopId = 'shp_pe_' + phase, ownerId = 'usr_pe_' + phase
await su`insert into voxbazaar.users (id, email, password_hash, full_name) values (${ownerId}, ${ownerId + '@example.test'}, ${H}, 'PE Seller')`
await su`insert into voxbazaar.shops (id, owner_id, slug, name, city, state, status) values (${shopId}, ${ownerId}, ${'pe-' + phase}, 'PE Shop', 'Austin', 'TX', 'approved')`
await su`insert into voxbazaar.payout_accounts (shop_id) values (${shopId})`

const store = createConnectStore(app as any)
resetConnectErrorDetailsCache()
check('store is ready as vb_app (no broad privileges)', await store.ready() === true)
check('error details are seen only after 0025', await connectErrorDetails(app as any) === (phase === 'after'))

const key = connectKey(crypto.randomUUID()), params = connectParams({ id: shopId, slug: 'pe-' + phase, name: 'PE Shop' }, { id: ownerId, email: ownerId + '@example.test' }, key, 'https://voxbooths.example')
const now = new Date().toISOString()
const op: ConnectOperation = { shop_id: shopId, operation_key: key, platform_account_id: 'acct_PLATFORM', api_version: '2026-10-28.endive', request_parameters: params,
  request_sha256: connectHash(params), state: 'prepared', attempt_count: 0, first_attempt_at: null, lease_expires_at: null, claim_token: null, linked_account_id: null,
  candidate_account_id: null, first_dispatch_at: null, dispatch_state: 'never_dispatched', last_error_code: null, response_sha256: null, created_at: now, updated_at: now,
  last_request_outcome: null, retry_policy: 'replay', provider_http_status: null, next_attempt_at: null }
await store.transaction(shopId, async (c) => { await c.insert(op) })
// Claimed, then Stripe answers 400: the shape hold() in lib/connect-onboarding.ts saves.
await store.transaction(shopId, async (c) => {
  const o = c.operation!; o.state = 'in_flight'; o.claim_token = crypto.randomUUID(); o.lease_expires_at = new Date(c.at + 60_000).toISOString()
  o.first_attempt_at = new Date(c.at).toISOString(); o.attempt_count = 1; await c.save(o)
})
const message = 'Stripe no longer recommends Accounts v1 for new Connect integrations. Create connected accounts with POST /v2/core/accounts instead.'
await store.transaction(shopId, async (c) => {
  const o = c.operation!; o.state = 'needs_reconciliation'; o.claim_token = null; o.lease_expires_at = null; o.last_request_outcome = 'response'; o.retry_policy = 'review'
  o.provider_http_status = 400; o.last_error_code = 'PROVIDER_VALIDATION_REVIEW'; o.next_attempt_at = new Date(c.at + 2000).toISOString()
  setProviderError(o, { type: 'invalid_request_error', code: 'parameter_invalid', param: 'individual[address][line1]', message, requestId: 'req_6kaZm6zEJ3w31E' })
  await c.save(o)
})
const [row] = await su`select state, provider_http_status, last_error_code, to_jsonb(o) as j from voxbazaar.connect_account_operations o where shop_id = ${shopId}`
check('the refused request is held for review', row.state === 'needs_reconciliation' && row.provider_http_status === 400 && row.last_error_code === 'PROVIDER_VALIDATION_REVIEW', row)
const list = await listConnectReviews(app as any), item = list.reviews.find((r) => r.shopId === shopId)
check('the review list shows the shop with a plain reason', list.available === true && item?.shopName === 'PE Shop' && item.reason === 'Stripe refused the request.' && item.providerHttpStatus === 400, list)

if (phase === 'before') {
  check('before 0025 nothing about Stripe\'s error is stored or shown', !('provider_request_id' in row.j) && item?.providerError === null && list.errorDetails === false, { row: row.j, item })
} else {
  check('Stripe\'s error details are stored', row.j.provider_request_id === 'req_6kaZm6zEJ3w31E' && row.j.provider_error_message === message &&
    row.j.provider_error_type === 'invalid_request_error' && row.j.provider_error_code === 'parameter_invalid' && row.j.provider_error_param === 'individual[address][line1]', row.j)
  check('the review list shows them', list.errorDetails === true && item?.providerError?.requestId === 'req_6kaZm6zEJ3w31E' && item.providerError.message === message, item)
  // Column shapes (CHECKs) refuse values the API would never write.
  check('a request id that is not req_... is refused', (await err(() => app`update voxbazaar.connect_account_operations set provider_request_id = 'abc' where shop_id = ${shopId}`)).includes('provider_request_id'))
  check('a message over 500 characters is refused', (await err(() => app`update voxbazaar.connect_account_operations set provider_error_message = ${'x'.repeat(501)} where shop_id = ${shopId}`)).includes('provider_error_message'))
  check('an empty message is refused', (await err(() => app`update voxbazaar.connect_account_operations set provider_error_message = '' where shop_id = ${shopId}`)).includes('provider_error_message'))
  check('an unusual error type is refused', (await err(() => app`update voxbazaar.connect_account_operations set provider_error_type = 'Bad Type' where shop_id = ${shopId}`)).includes('provider_error_type'))
  // The request identity stays protected: vb_app still cannot touch it, and the 0012 trigger is unchanged.
  check('vb_app still cannot change the request', (await err(() => app`update voxbazaar.connect_account_operations set request_parameters = '{}' where shop_id = ${shopId}`)).includes('permission denied'))
  const [p] = await su`select has_table_privilege('vb_app', 'voxbazaar.connect_account_operations', 'UPDATE,DELETE,TRUNCATE') as broad`
  check('vb_app has no table-wide UPDATE, DELETE or TRUNCATE', p.broad === false)
  // A later success clears the details (bind in lib/connect-onboarding.ts): linking needs a fresh claim.
  await store.transaction(shopId, async (c) => {
    const o = c.operation!; o.state = 'in_flight'; o.claim_token = crypto.randomUUID(); o.lease_expires_at = new Date(c.at + 60_000).toISOString(); o.attempt_count = 2; await c.save(o)
  })
  await store.transaction(shopId, async (c) => {
    const o = c.operation!; o.state = 'linked'; o.linked_account_id = 'acct_PE1'; o.candidate_account_id = 'acct_PE1'; o.claim_token = null; o.lease_expires_at = null
    o.last_request_outcome = 'response'; o.provider_http_status = 200; o.last_error_code = null; setProviderError(o, null); await c.save(o)
  })
  const [after] = await su`select provider_request_id, provider_error_message from voxbazaar.connect_account_operations where shop_id = ${shopId}`
  check('a later success clears them', after.provider_request_id === null && after.provider_error_message === null, after)
}
await app.close(); await su.close()
console.log(`connect provider errors (${phase}): ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
