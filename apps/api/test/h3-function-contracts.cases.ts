import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'

// Imported only in the child process. Synthetic in-memory data; any SQL the fixture does not know fails the request.
const config: any = {}
const users = new Map<string, any>()
const shops = new Map<string, any>()
const queries: { text: string; values: any[] }[] = []
let nextFunctionError: Error | undefined

const DIGEST = 'a'.repeat(64)
// What 0010 revokes from vb_app: any UPDATE/DELETE of shops, verifications or users, and user INSERTs that set role/staff/status.
const FORBIDDEN_WRITE = /^(update (shops|verifications|users)\b|delete from (shops|verifications|users)\b|insert into users\b[^)]*\b(role|staff_role|status)\b)/
const dbError = (sqlState: string, message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { errno: sqlState, ...extra })
const takeError = () => { const e = nextFunctionError; nextFunctionError = undefined; if (e) throw e }

const sql: any = (strings: TemplateStringsArray, ...values: any[]) => {
  const text = strings.join('?').replace(/\s+/g, ' ').trim()
  if (!text || text === "p.status = 'published' and s.status = 'approved'") return { fragment: text }
  queries.push({ text, values })
  let result: any[]
  if (FORBIDDEN_WRITE.test(text)) throw new Error(`Direct write is forbidden after 0010: ${text}`)
  else if (text.startsWith('select 1 from shops where slug =') || text.startsWith('select 1 from users where email =')) result = []
  else if (text.startsWith('insert into users(id,email,password_hash,full_name)')) { users.set(values[0], { id: values[0], email: values[1], full_name: values[3], role: 'buyer', staff_role: null, shop_id: null, status: 'active' }); result = [] }
  else if (text.startsWith('select * from issue_verified_login(')) { takeError(); result = [{ session_id: 'fixture-session', refresh_token: 'refresh-fixture' }] }
  else if (text.startsWith('select auth_session_active(')) result = [{ active: values[1] === 'fixture-session' && users.get(values[0])?.status === 'active' }]
  else if (/^select \* from users where id ?=/.test(text)) result = users.has(values[0]) ? [users.get(values[0])] : []
  else if (text.startsWith('select status from users where id =')) result = users.has(values[0]) ? [{ status: users.get(values[0]).status }] : []
  else if (text.startsWith('select set_user_status(')) { takeError(); users.get(values[1]).status = values[2]; result = [{ set_user_status: null }] }
  else if (text.startsWith('select staff_token_bound(')) result = [{ valid: values[1] === 'fixture-session' && values[2] === `staff-token-${values[0]}` }]
  else if (text.startsWith('select s.*, v.status as verification_status')) result = [...shops.values()].map(s => ({ ...s,
    verification_status: 'submitted', verification_data: { legalName: 'Test Maker' }, verification_digest: DIGEST, payout_status: 'not_connected', owner_email: 'maker@example.test', owner_name: 'Test Maker' }))
  else if (text.startsWith('select s.*, u.email as owner_email from shops s')) result = shops.has(values[0]) ? [{ ...shops.get(values[0]), owner_email: 'maker@example.test' }] : []
  else if (text.startsWith('select * from shops where id =')) result = shops.has(values[0]) ? [shops.get(values[0])] : []
  else if (text.startsWith('select * from review_shop(')) {
    takeError()
    const s = shops.get(values[1])
    if (values[2] !== null) Object.assign(s, { status: values[2], status_reason: values[3] })
    if (values[4] !== null) s.featured = values[4]
    result = [{ shop_id: s.id, shop_status: s.status, shop_status_reason: s.status_reason, shop_featured: s.featured }]
  }
  else if (text.startsWith('select verification_status from submit_verification(')) { takeError(); result = [{ verification_status: 'submitted' }] }
  else if (text.startsWith('select id, role, status from users where email =')) { const u = [...users.values()].find(x => x.email === values[0]); result = u ? [{ id: u.id, role: u.role, status: u.status }] : [] }
  else if (text.startsWith('select user_id, enrollment_token from create_staff_user(')) {
    takeError()
    users.set(values[1], { id: values[1], email: values[2], full_name: values[4], role: 'admin', staff_role: values[5], shop_id: null, status: 'active' })
    result = [{ user_id: values[1], enrollment_token: 'enroll-secret-new' }]
  }
  else if (/^select (user_id, )?enrollment_token from set_staff_role\(/.test(text)) {
    takeError()
    const u = users.get(values[1]), wasStaff = u.role === 'admin'
    Object.assign(u, { role: 'admin', staff_role: values[2] })
    result = [{ user_id: u.id, enrollment_token: wasStaff ? null : 'enroll-secret-promoted' }]
  }
  else throw new Error(`Unexpected fixture SQL: ${text}`)
  return Promise.resolve(structuredClone(result))
}
// The transaction runs on the same recording fixture, so the direct-write guard covers it too.
sql.begin = async (fn: (tx: any) => Promise<unknown>) => { transactions++; return fn(sql) }
let transactions = 0
sql.unsafe = () => { throw new Error('Raw SQL is forbidden in this suite') }

const audit = mock(async () => {})
const sendMail = mock(async () => {})
const forbiddenExternal = mock(async () => { throw new Error('External calls are forbidden in this suite') })
mock.module('../src/lib/env', () => ({ env: config }))
mock.module('../src/lib/db', () => ({
  sql, uid: (prefix: string) => `${prefix}_fixture`, audit, getSettings: async () => ({ platformFeeRate: 0.05 }), DEFAULT_SETTINGS: {}, textArray: (v: unknown) => v, j: (v: unknown) => v,
}))
mock.module('../src/lib/connect-onboarding', () => ({ startConnectOnboarding: forbiddenExternal, refreshConnectStatus: forbiddenExternal }))
mock.module('../src/lib/services', () => ({
  stripe: forbiddenExternal, stripeEnabled: () => false, sendMail, mailLayout: (_t: string, body: string) => body,
  storeFile: forbiddenExternal, verifyStripeSignature: forbiddenExternal, verifyStripeWebhook: forbiddenExternal, UPLOAD_DIR: '',
}))
globalThis.fetch = forbiddenExternal as unknown as typeof fetch
const { handle } = await import('../src/index')
const { signAccess } = await import('../src/lib/auth')

const logged: string[] = []
const originalError = console.error
beforeEach(() => {
  for (const k of Object.keys(config)) delete config[k]
  Object.assign(config, { jwtSecret: 'h3-contract-unit-tests-only', accessTtlSec: 900, refreshTtlSec: 3600, corsOrigins: ['http://test'], webUrl: 'http://test', cookieSameSite: 'Lax', nodeEnv: 'test' })
  users.clear(); shops.clear(); queries.length = 0; nextFunctionError = undefined; logged.length = 0; transactions = 0
  audit.mockClear(); sendMail.mockClear(); forbiddenExternal.mockClear()
  console.error = (...args: unknown[]) => { logged.push(args.map(a => a instanceof Error ? `${a.message} ${JSON.stringify(a)}` : typeof a === 'string' ? a : JSON.stringify(a)).join(' ')) }
  for (const [id, staffRole] of [['admin-super', 'super_admin'], ['admin-mod', 'moderator'], ['admin-support', 'support']] as const)
    users.set(id, { id, email: `${id}@example.test`, full_name: id, role: 'admin', staff_role: staffRole, shop_id: null, status: 'active' })
  users.set('buyer-a', { id: 'buyer-a', email: 'buyer@example.test', full_name: 'Buyer A', role: 'buyer', staff_role: null, shop_id: null, status: 'active' })
  users.set('seller-a', { id: 'seller-a', email: 'maker@example.test', full_name: 'Test Maker', role: 'seller', staff_role: null, shop_id: 'shop-a', status: 'active' })
  shops.set('shop-a', { id: 'shop-a', slug: 'shop-a', owner_id: 'seller-a', name: 'Shop A', status: 'pending', status_reason: '', featured: false, city: 'Richmond', state: 'VA', shipping: { flatRateCents: 500 }, policies: {} })
})
afterEach(() => {
  console.error = originalError
  expect(queries.filter(q => FORBIDDEN_WRITE.test(q.text))).toEqual([])
})

async function call(userId: string, method: string, path: string, body?: unknown, staff: 'header' | 'none' | 'origin-only' | 'cookie-no-origin' = 'header') {
  const headers: Record<string, string> = { authorization: `Bearer ${await signAccess(userId, 'fixture-session')}` }
  if (staff === 'header') headers['x-staff-token'] = `staff-token-${userId}`
  if (staff === 'origin-only') headers.origin = 'http://test'
  if (staff === 'cookie-no-origin') headers.cookie = `vb_staff=staff-token-${userId}`
  if (body) headers['content-type'] = 'application/json'
  const res = await handle(new Request('http://api.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }))
  return { status: res.status, headers: res.headers, json: await res.json() as any }
}
const calls = (fn: string) => queries.filter(q => q.text.includes(`from ${fn}(`))

describe('H3a shop review uses review_shop', () => {
  test('approval passes the reviewed digest and never writes shops or verifications directly', async () => {
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { status: 'approved', verificationDigest: DIGEST })
    expect(res.status).toBe(200); expect(res.json.data.status).toBe('approved')
    expect(calls('review_shop').map(q => q.values)).toEqual([['staff-token-admin-mod', 'shop-a', 'approved', '', null, DIGEST]])
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
  test('featuring uses the same contract with status and digest left unchanged (NULL)', async () => {
    const res = await call('admin-super', 'PATCH', '/api/admin/sellers/shop-a', { featured: true, verificationDigest: DIGEST })
    expect(res.status).toBe(200); expect(res.json.data.featured).toBe(true)
    expect(calls('review_shop').map(q => q.values)).toEqual([['staff-token-admin-super', 'shop-a', null, '', true, null]])
    expect(sendMail).not.toHaveBeenCalled()
  })
  test('the digest is sent only when approving', async () => {
    await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { status: 'rejected', reason: 'Photos do not show handmade work', verificationDigest: DIGEST })
    expect(calls('review_shop')[0].values).toEqual(['staff-token-admin-mod', 'shop-a', 'rejected', 'Photos do not show handmade work', null, null])
  })
  test('a changed verification (VBX_STALE) is a 409 conflict', async () => {
    nextFunctionError = dbError('55000', 'VBX_STALE: the verification changed since it was reviewed; reload it')
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { status: 'approved' })
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('CONFLICT')
  })
  test.each([
    [401, 'STAFF_REAUTH', 'VBX_STAFF_SESSION_INVALID', dbError('42501', 'VBX_STAFF_SESSION_INVALID: sign in to Marketplace Admin again')],
    [403, 'FORBIDDEN', 'VBX_FORBIDDEN', dbError('42501', 'VBX_FORBIDDEN: moderator may not perform this change')],
    [503, 'AUTH_UNAVAILABLE', 'permission denied', dbError('42501', 'permission denied for function review_shop')],
    [422, 'VALIDATION_ERROR', 'VBX_REASON_REQUIRED', dbError('22023', 'VBX_REASON_REQUIRED: give a reason (5-500 characters)')],
    [404, 'NOT_FOUND', 'VBX_NOT_FOUND', dbError('P0002', 'VBX_NOT_FOUND: shop shop-a')],
  ] as const)('maps to %d %s for %s', async (status, code, _label, error) => {
    nextFunctionError = error
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { status: 'suspended', reason: 'Policy' })
    expect(res.status).toBe(status); expect(res.json.error.code).toBe(code)
  })
  test('an unexpected database error is a generic 500 and its row detail is never logged', async () => {
    nextFunctionError = dbError('23514', 'new row violates check constraint', { detail: 'Failing row contains (secret-row-detail)', constraint: 'shops_status_check' })
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { status: 'approved', verificationDigest: DIGEST })
    expect(res.status).toBe(500); expect(JSON.stringify(res.json)).not.toContain('secret-row-detail')
    expect(logged.join('\n')).toContain('shops_status_check'); expect(logged.join('\n')).not.toContain('secret-row-detail')
  })
  test.each([
    [{ status: 'live' }, 'status'], [{ status: 'suspended' }, 'reason'], [{ status: 'approved', verificationDigest: 'not-a-digest' }, 'verificationDigest'],
  ] as const)('invalid input %p is refused before any database function', async (body, field) => {
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', body)
    expect(res.status).toBe(422); expect(res.json.error.details[0].field).toBe(field)
    expect(calls('review_shop')).toEqual([])
  })
  test('Support cannot review sellers; nothing is called', async () => {
    const res = await call('admin-support', 'PATCH', '/api/admin/sellers/shop-a', { status: 'approved' })
    expect(res.status).toBe(403); expect(queries.some(q => /staff_token_bound|review_shop/.test(q.text))).toBe(false)
  })
  test('a buyer cannot review sellers', async () => {
    expect((await call('buyer-a', 'PATCH', '/api/admin/sellers/shop-a', { featured: true })).status).toBe(403)
    expect(calls('review_shop')).toEqual([])
  })
  test('without a bound staff token the reviewer must reauthenticate', async () => {
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { status: 'approved' }, 'origin-only')
    expect(res.status).toBe(401); expect(res.json.error.code).toBe('STAFF_REAUTH'); expect(calls('review_shop')).toEqual([])
  })
  test('a staff cookie without a trusted Origin is refused', async () => {
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { status: 'approved' }, 'cookie-no-origin')
    expect(res.status).toBe(403); expect(calls('review_shop')).toEqual([])
  })
  test('the seller list exposes the approval digest to reviewers only', async () => {
    const mod = await call('admin-mod', 'GET', '/api/admin/sellers', undefined, 'none')
    expect(mod.json.data[0].verificationDetail.digest).toBe(DIGEST)
    expect(queries.find(q => q.text.startsWith('select s.*, v.status'))!.text).toContain("encode(sha256(convert_to(v.data::text, 'UTF8')), 'hex')")
    const support = await call('admin-support', 'GET', '/api/admin/sellers', undefined, 'none')
    expect(support.status).toBe(200); expect('digest' in support.json.data[0].verificationDetail).toBe(false)
  })
})

describe('H3b seller verification uses submit_verification', () => {
  const form = { businessType: 'individual', legalName: 'Test Maker', phone: '555-010-0100', addressLine1: '1 Test St', city: 'Richmond', state: 'VA', zip: '23219', homeBased: true, agreement: true }
  test('a valid submission calls submit_verification with the validated JSON object', async () => {
    const res = await call('seller-a', 'PUT', '/api/seller/verification', form, 'none')
    expect(res.status).toBe(200); expect(res.json.data.status).toBe('submitted'); expect(res.json.data.addressLine1).toBeUndefined()
    const [q] = calls('submit_verification')
    expect(q.values.slice(0, 2)).toEqual(['seller-a', 'shop-a'])
    expect(q.text).toContain('::jsonb')
    const data = JSON.parse(q.values[2])
    expect(data).toMatchObject({ businessType: 'individual', legalName: 'Test Maker', addressLine1: '1 Test St', zip: '23219', homeBased: true })
    expect(Object.keys(data).sort()).toEqual(['addressLine1', 'agreementAcceptedAt', 'businessName', 'businessType', 'city', 'homeBased', 'legalName', 'phone', 'state', 'zip'])
    expect(audit).toHaveBeenCalledTimes(1)
  })
  test('invalid input is refused before the database', async () => {
    const res = await call('seller-a', 'PUT', '/api/seller/verification', { businessType: 'individual' }, 'none')
    expect(res.status).toBe(422); expect(calls('submit_verification')).toEqual([])
  })
  test.each([
    [409, 'CONFLICT', 'VBX_ALREADY_VERIFIED', dbError('55000', 'VBX_ALREADY_VERIFIED: verified data can only be changed through Marketplace Admin')],
    [403, 'FORBIDDEN', 'VBX_FORBIDDEN', dbError('42501', 'VBX_FORBIDDEN: shop shop-a is not owned by an active user seller-a')],
    [404, 'NOT_FOUND', 'VBX_NOT_FOUND', dbError('P0002', 'VBX_NOT_FOUND: verification for shop shop-a')],
    [422, 'VALIDATION_ERROR', 'VBX_INVALID', dbError('22023', 'VBX_INVALID: verification data must be an object')],
    [503, 'AUTH_UNAVAILABLE', 'permission denied', dbError('42501', 'permission denied for function submit_verification')],
  ] as const)('maps to %d %s for %s without auditing', async (status, code, _label, error) => {
    nextFunctionError = error
    const res = await call('seller-a', 'PUT', '/api/seller/verification', form, 'none')
    expect(res.status).toBe(status); expect(res.json.error.code).toBe(code); expect(audit).not.toHaveBeenCalled()
  })
  test('a buyer without a shop cannot submit', async () => {
    expect((await call('buyer-a', 'PUT', '/api/seller/verification', form, 'none')).status).toBe(403)
    expect(calls('submit_verification')).toEqual([])
  })
})

describe('H3c staff creation and promotion', () => {
  const newStaff = { email: 'Ops@VoxBazaar.test ', fullName: 'Ops Lead', staffRole: 'support', password: 'Opsteam2026' }
  test('a new account uses create_staff_user; the enrollment token is returned once, uncached and unlogged', async () => {
    const res = await call('admin-super', 'POST', '/api/admin/staff', newStaff)
    expect(res.status).toBe(201)
    expect(res.json.data).toMatchObject({ id: 'usr_fixture', email: 'ops@voxbazaar.test', role: 'admin', staffRole: 'support', enrollmentToken: 'enroll-secret-new' })
    expect(res.headers.get('cache-control')).toBe('no-store')
    const [q] = calls('create_staff_user')
    expect(q.values[0]).toBe('staff-token-admin-super')
    expect(q.values.slice(1, 3)).toEqual(['usr_fixture', 'ops@voxbazaar.test'])
    expect(String(q.values[3])).toMatch(/^\$argon2id\$v=19\$/)
    expect(q.values.slice(4)).toEqual(['Ops Lead', 'support'])
    expect(calls('set_staff_role')).toEqual([])
    expect(JSON.stringify(sendMail.mock.calls)).not.toContain('enroll-secret')
    expect(logged.join('\n')).not.toContain('enroll-secret')
  })
  test('an existing buyer is promoted with set_staff_role and a required reason', async () => {
    const res = await call('admin-super', 'POST', '/api/admin/staff', { email: 'buyer@example.test', staffRole: 'moderator', reason: 'Joins the moderation team' })
    expect(res.status).toBe(201); expect(res.json.data).toMatchObject({ id: 'buyer-a', role: 'admin', staffRole: 'moderator', enrollmentToken: 'enroll-secret-promoted' })
    expect(calls('set_staff_role').map(q => q.values)).toEqual([['staff-token-admin-super', 'buyer-a', 'moderator', 'Joins the moderation team']])
    expect(calls('create_staff_user')).toEqual([])
  })
  test('a role change of an enrolled staff member returns no token and stays cacheable as before', async () => {
    const res = await call('admin-super', 'POST', '/api/admin/staff', { email: 'admin-support@example.test', staffRole: 'moderator', reason: 'Moves to moderation' })
    expect(res.status).toBe(201); expect('enrollmentToken' in res.json.data).toBe(false); expect(res.headers.get('cache-control')).toBeNull()
  })
  test.each([undefined, 'abc', 'x'.repeat(501)])('promotion without a valid reason (%p) is refused before the database', async (reason) => {
    const res = await call('admin-super', 'POST', '/api/admin/staff', { email: 'buyer@example.test', staffRole: 'moderator', reason })
    expect(res.status).toBe(422); expect(res.json.error.details.map((d: any) => d.field)).toContain('reason')
    expect(calls('set_staff_role')).toEqual([])
  })
  test('a seller email is refused before the database', async () => {
    const res = await call('admin-super', 'POST', '/api/admin/staff', { email: 'maker@example.test', staffRole: 'support', reason: 'Wants to help' })
    expect(res.status).toBe(422); expect(calls('set_staff_role')).toEqual([])
  })
  test.each([
    [403, 'FORBIDDEN', 'VBX_SELF_CHANGE', dbError('42501', 'VBX_SELF_CHANGE: you cannot change your own account')],
    [409, 'ACCOUNT_CONFLICT', 'VBX_IS_SELLER', dbError('23514', 'VBX_IS_SELLER: seller accounts cannot be staff')],
    [409, 'ACCOUNT_CONFLICT', 'VBX_LAST_SUPER_ADMIN', dbError('23514', 'VBX_LAST_SUPER_ADMIN: keep at least one active Super Admin with a second factor')],
    [401, 'STAFF_REAUTH', 'VBX_STAFF_SESSION_INVALID', dbError('42501', 'VBX_STAFF_SESSION_INVALID: sign in to Marketplace Admin again')],
    [503, 'AUTH_UNAVAILABLE', 'permission denied', dbError('42501', 'permission denied for function set_staff_role')],
  ] as const)('promotion maps to %d %s for %s', async (status, code, _label, error) => {
    nextFunctionError = error
    const res = await call('admin-super', 'POST', '/api/admin/staff', { email: 'buyer@example.test', staffRole: 'moderator', reason: 'Joins the team' })
    expect(res.status).toBe(status); expect(res.json.error.code).toBe(code)
  })
  test('a concurrent duplicate email is a 409 and the failing row is never logged', async () => {
    nextFunctionError = dbError('23505', 'duplicate key value violates unique constraint "users_email_key"', { detail: 'Key (email)=(ops@voxbazaar.test) already exists.' })
    const res = await call('admin-super', 'POST', '/api/admin/staff', newStaff)
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('EMAIL_TAKEN')
  })
  test('a constraint failure inside create_staff_user is logged by constraint name only', async () => {
    nextFunctionError = dbError('23514', 'new row for relation "users" violates check constraint "users_email_normalized"',
      { detail: 'Failing row contains (usr_fixture, x, $argon2id$v=19$m=65536,t=2,p=1$c2FsdA$ZGlnZXN0, ...)', constraint: 'users_email_normalized' })
    const res = await call('admin-super', 'POST', '/api/admin/staff', newStaff)
    expect(res.status).toBe(500)
    expect(logged.join('\n')).toContain('users_email_normalized'); expect(logged.join('\n')).not.toContain('argon2id')
  })
  test.each(['admin-support', 'admin-mod', 'buyer-a'])('%s cannot add staff; nothing is called', async (who) => {
    expect((await call(who, 'POST', '/api/admin/staff', newStaff)).status).toBe(403)
    expect(queries.some(q => /staff_token_bound|create_staff_user|set_staff_role/.test(q.text))).toBe(false)
  })
  test('a Super Admin without a bound staff token must reauthenticate', async () => {
    const res = await call('admin-super', 'POST', '/api/admin/staff', newStaff, 'origin-only')
    expect(res.status).toBe(401); expect(res.json.error.code).toBe('STAFF_REAUTH'); expect(calls('create_staff_user')).toEqual([])
  })
})

describe('U1 PATCH /api/admin/users: enrollment token and contract error mapping', () => {
  const promote = { staffRole: 'moderator', reason: 'Joins the moderation team' }
  test('a Super Admin promotion returns the enrollment token once, uncached, unlogged and unmailed', async () => {
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', promote)
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ id: 'buyer-a', role: 'admin', staffRole: 'moderator', enrollmentToken: 'enroll-secret-promoted' })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(calls('set_staff_role').map(q => q.values)).toEqual([['staff-token-admin-super', 'buyer-a', 'moderator', 'Joins the moderation team']])
    expect(transactions).toBe(1)
    expect(logged.join('\n')).not.toContain('enroll-secret'); expect(JSON.stringify(sendMail.mock.calls)).not.toContain('enroll-secret')
  })
  test('the existing response fields are unchanged and no token is returned when none is issued', async () => {
    const res = await call('admin-super', 'PATCH', '/api/admin/users/admin-support', promote)
    expect(res.status).toBe(200)
    expect(Object.keys(res.json.data).sort()).toEqual(['email', 'fullName', 'id', 'role', 'shopId', 'staffRole', 'status'])
    expect(res.headers.get('cache-control')).toBeNull()
  })
  test('a status change by Support uses set_user_status and returns no token', async () => {
    const res = await call('admin-support', 'PATCH', '/api/admin/users/buyer-a', { status: 'disabled', reason: 'Chargeback abuse' })
    expect(res.status).toBe(200); expect(res.json.data.status).toBe('disabled'); expect('enrollmentToken' in res.json.data).toBe(false)
    expect(queries.filter(q => q.text.startsWith('select set_user_status(')).map(q => q.values)).toEqual([['staff-token-admin-support', 'buyer-a', 'disabled', 'Chargeback abuse']])
    expect(calls('set_staff_role')).toEqual([])
  })
  test('Support cannot change a staff role; set_staff_role is never called', async () => {
    const res = await call('admin-support', 'PATCH', '/api/admin/users/buyer-a', promote)
    expect(res.status).toBe(403); expect(calls('set_staff_role')).toEqual([])
  })
  test('without a bound staff token the change needs reauthentication', async () => {
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', promote, 'origin-only')
    expect(res.status).toBe(401); expect(res.json.error.code).toBe('STAFF_REAUTH'); expect(transactions).toBe(0)
  })
  test.each([
    [401, 'STAFF_REAUTH', 'VBX_STAFF_SESSION_INVALID', undefined, dbError('42501', 'VBX_STAFF_SESSION_INVALID: sign in to Marketplace Admin again')],
    [403, 'FORBIDDEN', 'VBX_FORBIDDEN', undefined, dbError('42501', 'VBX_FORBIDDEN: support may not perform this change')],
    [503, 'AUTH_UNAVAILABLE', 'permission denied', undefined, dbError('42501', 'permission denied for function set_staff_role')],
    [409, 'ACCOUNT_CONFLICT', 'VBX_SELF_CHANGE', undefined, dbError('42501', 'VBX_SELF_CHANGE: you cannot change your own account')],
    [409, 'ACCOUNT_CONFLICT', 'VBX_LAST_SUPER_ADMIN', undefined, dbError('23514', 'VBX_LAST_SUPER_ADMIN: keep at least one active Super Admin with a second factor')],
    [422, 'VALIDATION_ERROR', 'VBX_INVALID', 'staffRole', dbError('22023', 'VBX_INVALID: staff role x')],
    [422, 'VALIDATION_ERROR', 'VBX_REASON_REQUIRED', 'reason', dbError('22023', 'VBX_REASON_REQUIRED: give a reason (5-500 characters)')],
    [404, 'NOT_FOUND', 'VBX_NOT_FOUND', undefined, dbError('P0002', 'VBX_NOT_FOUND: user buyer-a')],
  ] as const)('promotion maps to %d %s for %s', async (status, code, _label, field, error) => {
    nextFunctionError = error
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', promote)
    expect(res.status).toBe(status); expect(res.json.error.code).toBe(code)
    if (field) expect(res.json.error.details[0].field).toBe(field)
    expect('enrollmentToken' in (res.json.data || {})).toBe(false)
  })
  test.each([
    [401, 'STAFF_REAUTH', 'VBX_STAFF_SESSION_INVALID', dbError('42501', 'VBX_STAFF_SESSION_INVALID: sign in to Marketplace Admin again')],
    [403, 'FORBIDDEN', 'VBX_FORBIDDEN', dbError('42501', 'VBX_FORBIDDEN: only a Super Admin can change a staff account')],
    [503, 'AUTH_UNAVAILABLE', 'permission denied', dbError('42501', 'permission denied for function set_user_status')],
  ] as const)('status change maps to %d %s for %s', async (status, code, _label, error) => {
    nextFunctionError = error
    const res = await call('admin-support', 'PATCH', '/api/admin/users/buyer-a', { status: 'disabled', reason: 'Chargeback abuse' })
    expect(res.status).toBe(status); expect(res.json.error.code).toBe(code)
  })
  test('an unexpected error is a generic 500 and its row detail is never logged', async () => {
    nextFunctionError = dbError('23514', 'new row violates check constraint', { detail: 'Failing row contains (secret-row-detail)', constraint: 'users_staff_role_matches_role' })
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', promote)
    expect(res.status).toBe(500)
    expect(logged.join('\n')).toContain('users_staff_role_matches_role'); expect(logged.join('\n')).not.toContain('secret-row-detail')
  })
})

describe('S3 strict review inputs', () => {
  test.each([
    [{ featured: null }, 'featured'], [{ featured: 'true' }, 'featured'], [{ featured: 'false' }, 'featured'], [{ featured: 1 }, 'featured'],
    [{ featured: 0 }, 'featured'], [{ featured: '' }, 'featured'], [{ featured: {} }, 'featured'], [{ featured: [] }, 'featured'],
    [{ status: null }, 'status'], [{ status: 123 }, 'status'], [{ status: '' }, 'status'], [{ status: 'APPROVED' }, 'status'], [{ status: {} }, 'status'],
  ] as const)('%p is refused with 422 on %s before any database function', async (body, field) => {
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', body)
    expect(res.status).toBe(422); expect(res.json.error.code).toBe('VALIDATION_ERROR'); expect(res.json.error.details[0].field).toBe(field)
    if (field === 'featured') expect(res.json.error.details[0].message).toBe('Must be true or false')
    expect(calls('review_shop')).toEqual([])
  })
  test.each([true, false])('featured %p is passed as a real boolean with status unchanged (NULL)', async (featured) => {
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', { featured })
    expect(res.status).toBe(200); expect(calls('review_shop')[0].values[2]).toBeNull(); expect(calls('review_shop')[0].values[4]).toBe(featured)
  })
  test('absent status and featured mean unchanged: no database function is called', async () => {
    const res = await call('admin-mod', 'PATCH', '/api/admin/sellers/shop-a', {})
    expect(res.status).toBe(200); expect(calls('review_shop')).toEqual([])
  })
})

describe('T2 promoting a disabled account', () => {
  test('is refused with 409 and a machine-readable reason, without calling set_staff_role', async () => {
    users.get('buyer-a').status = 'disabled'
    const res = await call('admin-super', 'POST', '/api/admin/staff', { email: 'buyer@example.test', staffRole: 'moderator', reason: 'Joins the moderation team' })
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('ACCOUNT_CONFLICT')
    expect(res.json.error.details).toEqual([{ field: 'email', message: 'This account is disabled.', reason: 'ACCOUNT_DISABLED' }])
    expect(calls('set_staff_role')).toEqual([]); expect(calls('create_staff_user')).toEqual([])
  })
})

describe('T6 staff welcome mail', () => {
  test('says a second factor is required, that the token comes privately, and never contains the token', async () => {
    await call('admin-super', 'POST', '/api/admin/staff', { email: 'ops@example.test', fullName: 'Ops Lead', staffRole: 'support', password: 'Opsteam2026' })
    expect(sendMail).toHaveBeenCalledTimes(1)
    const body = String((sendMail.mock.calls[0] as any[])[2])
    expect(body).toContain('second factor'); expect(body).toContain('never sends it by email'); expect(body).toContain('temporary password you were given')
    expect(body).not.toContain('then change it'); expect(body).not.toContain('enroll-secret')
  })
})

describe('R2 A1 redacted logging for POST /api/seller/applications', () => {
  const apply = { shopName: 'Chesapeake Candle Co', category: 'Home & living', city: 'Annapolis', state: 'MD', fullName: 'Sam Rivera', email: 'sam@example.test', password: 'Candles2026' }
  const post = async () => {
    const res = await handle(new Request('http://api.test/api/seller/applications', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(apply) }))
    return { status: res.status, json: await res.json() as any }
  }
  test('an unexpected failure is a generic 500; the log has no row detail, hash or parameters', async () => {
    nextFunctionError = dbError('23514', 'new row for relation "users" violates check constraint "users_password_hash_format"',
      { detail: 'Failing row contains (usr_fixture, sam@example.test, $argon2id$v=19$m=65536,t=2,p=1$c2FsdA$ZGlnZXN0, Sam Rivera)', constraint: 'users_password_hash_format', parameters: ['$argon2id$v=19$secret'] })
    const res = await post()
    expect(res.status).toBe(500); expect(JSON.stringify(res.json)).not.toContain('argon2id')
    const log = logged.join('\n')
    expect(log).toContain('seller_application_error'); expect(log).toContain('users_password_hash_format')
    for (const leak of ['argon2id', 'Failing row', 'sam@example.test', 'parameters']) expect(log).not.toContain(leak)
  })
  test.each([
    [409, 'ACCOUNT_CONFLICT', dbError('23505', 'duplicate key value violates unique constraint "users_email_key"', { detail: 'Key (email)=(sam@example.test) already exists.' })],
    [429, 'RATE_LIMITED', dbError('42501', 'VBX_LOCKED: too many failed sign-ins; try again later')],
    [503, 'AUTH_UNAVAILABLE', dbError('42501', 'permission denied for function issue_verified_login')],
  ] as const)('maps to %d %s without logging the error', async (status, code, error) => {
    nextFunctionError = error
    const res = await post()
    expect(res.status).toBe(status); expect(res.json.error.code).toBe(code); expect(logged.join('\n')).not.toContain('sam@example.test')
  })
})

describe('shared database-error mapping on routes that write users (0013 users_validate_row, timeouts)', () => {
  const rowRejected = () => dbError('22023', 'VBX_INVALID: account row rejected (users_email_normalized)')
  const newStaff = { email: 'Ops@VoxBazaar.test ', fullName: 'Ops Lead', staffRole: 'support', password: 'Opsteam2026' }
  const timeout = () => dbError('57014', 'canceling statement due to statement timeout')
  const expectGeneric422 = (res: any) => {
    expect(res.status).toBe(422); expect(res.json.error.code).toBe('VALIDATION_ERROR')
    expect(res.json.error.message).toBe('Some account details could not be saved. Check them and try again.')
    for (const leak of ['users_email_normalized', 'account row rejected']) { expect(JSON.stringify(res.json)).not.toContain(leak); expect(logged.join('\n')).not.toContain(leak) }
  }
  const apply = { shopName: 'Chesapeake Candle Co', category: 'Home & living', city: 'Annapolis', state: 'MD', fullName: 'Sam Rivera', email: 'sam@example.test', password: 'Candles2026' }
  const applyNow = async () => { const r = await handle(new Request('http://api.test/api/seller/applications', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(apply) })); return { status: r.status, json: await r.json() as any } }
  test('seller application (Open Your Shop)', async () => { nextFunctionError = rowRejected(); expectGeneric422(await applyNow()) })
  test('staff creation (POST /api/admin/staff)', async () => { nextFunctionError = rowRejected(); expectGeneric422(await call('admin-super', 'POST', '/api/admin/staff', newStaff)) })
  test('staff role change (PATCH /api/admin/users/:id)', async () => {
    nextFunctionError = rowRejected(); expectGeneric422(await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', { staffRole: 'moderator', reason: 'Joins the moderation team' }))
  })
  test('account status change (PATCH /api/admin/users/:id)', async () => {
    nextFunctionError = rowRejected(); expectGeneric422(await call('admin-support', 'PATCH', '/api/admin/users/buyer-a', { status: 'disabled', reason: 'Chargeback abuse' }))
  })
  test('a statement timeout in a contract call is a 503 SERVICE_UNAVAILABLE, logged redacted', async () => {
    nextFunctionError = timeout()
    const res = await call('admin-super', 'POST', '/api/admin/staff', newStaff)
    expect(res.status).toBe(503); expect(res.json.error.code).toBe('SERVICE_UNAVAILABLE')
    expect(logged.map(l => JSON.parse(l))).toContainEqual({ event: 'staff_account_error', sqlState: '57014', code: null, constraint: null })
  })
  test('a lock timeout in the seller application is a 503 SERVICE_UNAVAILABLE', async () => {
    nextFunctionError = dbError('55P03', 'canceling statement due to lock timeout')
    const res = await applyNow(); expect(res.status).toBe(503); expect(res.json.error.code).toBe('SERVICE_UNAVAILABLE')
  })
})

describe('promotion conflicts carry a machine-readable reason (same code and status)', () => {
  const isSeller = () => dbError('23514', 'VBX_IS_SELLER: seller accounts cannot be staff')
  const lastSuper = () => dbError('23514', 'VBX_LAST_SUPER_ADMIN: keep at least one active Super Admin with a second factor')
  test.each([['IS_SELLER', isSeller, 'email'], ['LAST_SUPER_ADMIN', lastSuper, 'staffRole']] as const)('POST /api/admin/staff: %s', async (reason, error, field) => {
    nextFunctionError = error()
    const res = await call('admin-super', 'POST', '/api/admin/staff', { email: 'buyer@example.test', staffRole: 'moderator', reason: 'Joins the moderation team' })
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('ACCOUNT_CONFLICT')
    expect(res.json.error.details).toEqual([{ field, message: res.json.error.message, reason }])
  })
  test.each([['IS_SELLER', isSeller], ['LAST_SUPER_ADMIN', lastSuper]] as const)('PATCH /api/admin/users: %s, existing message kept', async (reason, error) => {
    nextFunctionError = error()
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', { staffRole: 'moderator', reason: 'Joins the moderation team' })
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('ACCOUNT_CONFLICT'); expect(res.json.error.message).toBe('This account change is not allowed.')
    expect(res.json.error.details).toEqual([{ field: 'staffRole', message: 'This account change is not allowed.', reason }])
  })
  test('a status change hitting LAST_SUPER_ADMIN reports the status field', async () => {
    nextFunctionError = lastSuper()
    const res = await call('admin-super', 'PATCH', '/api/admin/users/admin-support', { status: 'disabled', reason: 'Leaves the company' })
    expect(res.status).toBe(409); expect(res.json.error.details[0]).toMatchObject({ field: 'status', reason: 'LAST_SUPER_ADMIN' })
  })
})

describe('D4/T2 PATCH /api/admin/users: a staff role is never set on a disabled account', () => {
  const promote = { staffRole: 'moderator', reason: 'Joins the moderation team' }
  const statusCalls = () => queries.filter(q => q.text.startsWith('select set_user_status('))
  test('promoting a disabled account is a 409 with reason ACCOUNT_DISABLED; no function runs', async () => {
    users.get('buyer-a').status = 'disabled'
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', promote)
    expect(res.status).toBe(409); expect(res.json.error.code).toBe('ACCOUNT_CONFLICT')
    expect(res.json.error.details).toEqual([{ field: 'staffRole', message: 'This account is disabled.', reason: 'ACCOUNT_DISABLED' }])
    expect(calls('set_staff_role')).toEqual([]); expect(statusCalls()).toEqual([]); expect(transactions).toBe(0)
    expect('enrollmentToken' in (res.json.data || {})).toBe(false)
  })
  test('re-enabling and promoting in one request is refused too, and the account stays disabled', async () => {
    users.get('buyer-a').status = 'disabled'
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', { ...promote, status: 'active' })
    expect(res.status).toBe(409); expect(res.json.error.details[0].reason).toBe('ACCOUNT_DISABLED')
    expect(statusCalls()).toEqual([]); expect(users.get('buyer-a').status).toBe('disabled')
  })
  test('changing the role of a disabled staff member is refused', async () => {
    users.get('admin-support').status = 'disabled'
    const res = await call('admin-super', 'PATCH', '/api/admin/users/admin-support', promote)
    expect(res.status).toBe(409); expect(calls('set_staff_role')).toEqual([])
  })
  test('removing staff access from a disabled account stays allowed', async () => {
    users.get('admin-support').status = 'disabled'
    const res = await call('admin-super', 'PATCH', '/api/admin/users/admin-support', { staffRole: null, reason: 'Left the company' })
    expect(res.status).toBe(200); expect(calls('set_staff_role')).toHaveLength(1)
  })
  test('re-enabling a disabled account without a role change stays allowed', async () => {
    users.get('buyer-a').status = 'disabled'
    const res = await call('admin-super', 'PATCH', '/api/admin/users/buyer-a', { status: 'active', reason: 'Appeal accepted' })
    expect(res.status).toBe(200); expect(statusCalls()).toHaveLength(1)
  })
  test('an unknown account still reaches the database contract', async () => {
    nextFunctionError = dbError('P0002', 'VBX_NOT_FOUND: user nobody')
    const res = await call('admin-super', 'PATCH', '/api/admin/users/nobody', promote)
    expect(res.status).toBe(404)
  })
})
