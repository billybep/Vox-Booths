// Migration 0026 (clearing a refused Connect setup) with lib/connect-store.ts and lib/connect-reviews.ts, against a
// DISPOSABLE cluster as vb_app with the app's own search_path, like the deployed API.
// VBX_PHASE=before: the cluster has 0001-0025 (clearing is unavailable, the API keeps working). VBX_PHASE=after: 0026 is applied.
// Runs ONLY on the cluster that docs/database/audit/tools/verify-connect-clearances.sh creates. Not discovered by `bun test`.
import { SQL } from 'bun'
import { createConnectStore } from '../src/lib/connect-store'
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
if (cluster !== 'vbx-connect-clear-verify') throw new Error('not the disposable connect-clear-verify cluster; refusing')
console.log('server :: ' + (await su`select version() as v`)[0].v + ' :: phase ' + phase)

const store = createConnectStore(app as any)
const PLATFORM = 'acct_PLATFORM', VERSION = '2026-10-28.endive'
const H = '$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo'
/** A shop whose one setup request ended as `outcome` with `status` (the shape hold() in lib/connect-onboarding.ts saves). */
async function stopped(tag: string, outcome: 'response' | 'unknown', status: number | null, attempts = 1) {
  const shopId = 'shp_cl_' + phase + '_' + tag, ownerId = 'usr_cl_' + phase + '_' + tag
  await su`insert into voxbazaar.users (id, email, password_hash, full_name) values (${ownerId}, ${ownerId + '@example.test'}, ${H}, 'CL Seller')`
  await su`insert into voxbazaar.shops (id, owner_id, slug, name, city, state, status) values (${shopId}, ${ownerId}, ${'cl-' + phase + '-' + tag}, 'CL Shop', 'Austin', 'TX', 'approved')`
  await su`insert into voxbazaar.payout_accounts (shop_id) values (${shopId})`
  const key = connectKey(crypto.randomUUID()), params = connectParams({ id: shopId, slug: 'cl', name: 'CL Shop' }, { email: ownerId + '@example.test' }, key, 'https://voxbooths.example')
  const now = new Date().toISOString()
  const op: ConnectOperation = { shop_id: shopId, operation_key: key, platform_account_id: PLATFORM, api_version: VERSION, request_parameters: params,
    request_sha256: connectHash(params), state: 'prepared', attempt_count: 0, first_attempt_at: null, lease_expires_at: null, claim_token: null, linked_account_id: null,
    candidate_account_id: null, first_dispatch_at: null, dispatch_state: 'never_dispatched', last_error_code: null, response_sha256: null, created_at: now, updated_at: now,
    last_request_outcome: null, retry_policy: 'replay', provider_http_status: null, next_attempt_at: null }
  await store.transaction(shopId, async (c) => { await c.insert(op) })
  for (let n = 1; n <= attempts; n++) {
    await store.transaction(shopId, async (c) => {
      const o = c.operation!; o.state = 'in_flight'; o.claim_token = crypto.randomUUID(); o.lease_expires_at = new Date(c.at + 60_000).toISOString()
      o.first_attempt_at ??= new Date(c.at).toISOString(); o.attempt_count = n; await c.save(o); if (n === 1) { o.dispatch_state = 'possible'; await c.save(o) }
    })
    await store.transaction(shopId, async (c) => {
      const o = c.operation!; o.state = 'needs_reconciliation'; o.claim_token = null; o.lease_expires_at = null; o.last_request_outcome = outcome
      o.retry_policy = 'review'; o.provider_http_status = status; o.last_error_code = outcome === 'response' ? 'PROVIDER_VALIDATION_REVIEW' : 'ACCOUNT_OUTCOME_UNCERTAIN'
      if (outcome === 'response') setProviderError(o, { type: 'invalid_request_error', code: null, param: null, message: 'Stripe refused it.', requestId: 'req_CL' + tag })
      await c.save(o)
    })
  }
  return { shopId, key, ownerId }
}
const fresh = () => connectKey(crypto.randomUUID())
const rearmArgs = (shopId: string, expectedKey: string, newKey: string) => {
  const parameters = connectParams({ id: shopId, slug: 'cl', name: 'CL Shop' }, { email: 'owner@example.test' }, newKey, 'https://voxbooths.example')
  return { expectedKey, newKey, platformAccountId: PLATFORM, apiVersion: VERSION, parameters, sha256: connectHash(parameters), clearedBy: 'usr_admin', reason: 'Stripe refused Accounts v1' }
}
const journal = async (shopId: string) => (await su`select to_jsonb(o) as j from voxbazaar.connect_account_operations o where shop_id = ${shopId}`)[0].j

const refused = await stopped('refused', 'response', 400)
check('store is ready as vb_app (no broad privileges)', await store.ready() === true)
const list = await listConnectReviews(app as any), item = list.reviews.find((r) => r.shopId === refused.shopId)
check('the review list marks the refused setup as clearable', item?.clearable === true && item.clearBlocked === null, item)
check('clearing is available only after 0026', (await store.clearReady!()) === (phase === 'after') && list.clearAvailable === (phase === 'after'), list.clearAvailable)

if (phase === 'before') {
  check('before 0026 there is no clear function', (await err(() => store.transaction(refused.shopId, async (c) => c.rearm!(rearmArgs(refused.shopId, refused.key, fresh()))))).includes('rearm_connect_operation'))
} else {
  const before = await journal(refused.shopId)
  // Direct writes stay impossible: vb_app has no UPDATE on the identity and cannot write clearances; the trigger refuses even the superuser.
  check('vb_app still cannot change the operation key', (await err(() => app`update voxbazaar.connect_account_operations set operation_key = ${fresh()} where shop_id = ${refused.shopId}`)).includes('permission denied'))
  check('vb_app cannot write a clearance record itself', (await err(() => app`insert into voxbazaar.connect_operation_clearances (old_operation_key, new_operation_key, shop_id, old_platform_account_id, old_api_version, old_request_parameters, old_request_sha256, old_state, old_attempt_count, old_dispatch_state, old_created_at, old_updated_at, cleared_by) values (${refused.key}, ${fresh()}, ${refused.shopId}, 'acct_X', 'v', '{}', 'x', 's', 1, 'possible', now(), now(), 'usr_x')`)).includes('permission denied'))
  check('the trigger refuses an identity change without a clearance', (await err(() => su`update voxbazaar.connect_account_operations set operation_key = ${fresh()} where shop_id = ${refused.shopId}`)).includes('immutable'))
  const stale = fresh()
  await su`insert into voxbazaar.connect_operation_clearances (old_operation_key, new_operation_key, shop_id, old_platform_account_id, old_api_version, old_request_parameters, old_request_sha256, old_state, old_attempt_count, old_dispatch_state, old_created_at, old_updated_at, cleared_by, cleared_at)
    values (${'vb-connect-test-' + crypto.randomUUID() + '-account-v1'}, ${stale}, ${refused.shopId}, 'acct_X', 'v', '{}', 'x', 's', 1, 'possible', now(), now(), 'usr_x', now() - interval '1 day')`
  check('a clearance from another transaction does not unlock the trigger', (await err(() => su`update voxbazaar.connect_account_operations set operation_key = ${stale} where shop_id = ${refused.shopId}`)).includes('immutable'))
  // The function refuses anything that is not a single refused request.
  check('a wrong expected key clears nothing', await store.transaction(refused.shopId, async (c) => c.rearm!(rearmArgs(refused.shopId, fresh(), fresh()))) === false)
  const uncertain = await stopped('uncertain', 'unknown', null)
  check('an uncertain outcome is never cleared', await store.transaction(uncertain.shopId, async (c) => c.rearm!(rearmArgs(uncertain.shopId, uncertain.key, fresh()))) === false)
  const conflict = await stopped('conflict', 'response', 409)
  check('an HTTP 409 is never cleared', await store.transaction(conflict.shopId, async (c) => c.rearm!(rearmArgs(conflict.shopId, conflict.key, fresh()))) === false)
  const twice = await stopped('twice', 'response', 400, 2)
  check('a setup tried twice is never cleared', await store.transaction(twice.shopId, async (c) => c.rearm!(rearmArgs(twice.shopId, twice.key, fresh()))) === false)
  check('refusals change nothing', JSON.stringify(await journal(refused.shopId)) === JSON.stringify(before))
  // The clear itself.
  const newKey = fresh()
  const ok = await store.transaction(refused.shopId, async (c) => { const r = await c.rearm!(rearmArgs(refused.shopId, refused.key, newKey)); return r && c.operation?.operation_key === newKey })
  check('a single refused request is cleared', ok === true)
  const after = await journal(refused.shopId)
  check('the journal row is a fresh, never-sent request with the new key', after.operation_key === newKey && after.state === 'prepared' && after.attempt_count === 0 &&
    after.first_attempt_at === null && after.first_dispatch_at === null && after.dispatch_state === 'never_dispatched' && after.retry_policy === 'replay' &&
    after.provider_http_status === null && after.provider_request_id === null && after.last_error_code === null && after.request_parameters.metadata.connect_operation_key === newKey, after)
  const [cl] = await app`select * from voxbazaar.connect_operation_clearances where old_operation_key = ${refused.key}`
  check('the old request is kept as a clearance record', cl?.new_operation_key === newKey && cl.old_provider_http_status === 400 && cl.old_provider_request_id === 'req_CLrefused' &&
    cl.old_request_sha256 === before.request_sha256 && cl.cleared_by === 'usr_admin' && cl.reason === 'Stripe refused Accounts v1' && cl.old_attempt_count === 1, cl)
  check('the same setup cannot be cleared twice', await store.transaction(refused.shopId, async (c) => c.rearm!(rearmArgs(refused.shopId, newKey, fresh()))) === false)
  // The seller starts again: the fresh row is claimed and its dispatch is recorded under the unchanged trigger rules.
  await store.transaction(refused.shopId, async (c) => {
    const o = c.operation!; o.state = 'in_flight'; o.claim_token = crypto.randomUUID(); o.lease_expires_at = new Date(c.at + 60_000).toISOString()
    o.first_attempt_at = new Date(c.at).toISOString(); o.attempt_count = 1; await c.save(o); o.dispatch_state = 'possible'; await c.save(o)
  })
  const claimed = await journal(refused.shopId)
  check('the new request is claimed and dispatched normally', claimed.state === 'in_flight' && claimed.dispatch_state === 'possible' && claimed.first_dispatch_at !== null, claimed)
  const [p] = await su`select has_table_privilege('vb_app', 'voxbazaar.connect_account_operations', 'UPDATE,DELETE,TRUNCATE') as broad,
    has_table_privilege('vb_app', 'voxbazaar.connect_operation_clearances', 'INSERT,UPDATE,DELETE,TRUNCATE') as write,
    has_function_privilege('public', 'voxbazaar.rearm_connect_operation(text,text,text,text,text,jsonb,text,text,text)', 'EXECUTE') as public_exec`
  check('vb_app gains no write privilege; PUBLIC cannot call the function', p.broad === false && p.write === false && p.public_exec === false, p)
  check('the store is still ready after 0026', await store.ready() === true)
}
await app.close(); await su.close()
console.log(`connect clearances (${phase}): ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
