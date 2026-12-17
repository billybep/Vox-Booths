import { describe, expect, test } from 'bun:test'
import { allocateCents, canResolve, createDisputeRecorder, disputeShares, disputeStatus, sellerDisputeDto, type DisputeStore } from '../src/lib/disputes'
import { disputeRoutes } from '../src/routes/disputes'
import { Router } from '../src/lib/http'

describe('dispute money (integer cents)', () => {
  test('allocation adds up exactly and follows the shop order totals', () => {
    expect(allocateCents(1000, [2000, 1000, 1000])).toEqual([500, 250, 250])
    expect(allocateCents(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(allocateCents(0, [5, 5])).toEqual([0, 0])
    expect(allocateCents(7, [0, 0])).toEqual([0, 0])
    for (const total of [1, 99, 12345, 999999]) {
      const parts = allocateCents(total, [3333, 1, 6666, 250])
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total)
      expect(parts.every(Number.isInteger)).toBe(true)
    }
    expect(() => allocateCents(1.5, [1])).toThrow()
    expect(() => allocateCents(10, [-1])).toThrow()
  })
  test('the recoverable amount never exceeds what the seller was paid', () => {
    const shares = disputeShares(6000, [
      { id: 'vo1', shop_id: 's1', total_cents: 4000, transferred_cents: 3600 },
      { id: 'vo2', shop_id: 's2', total_cents: 2000, transferred_cents: 0 },
    ])
    expect(shares).toEqual([
      { vendorOrderId: 'vo1', shopId: 's1', amountCents: 4000, transferredCents: 3600, recoveryCents: 3600 },
      { vendorOrderId: 'vo2', shopId: 's2', amountCents: 2000, transferredCents: 0, recoveryCents: 0 },
    ])
  })
  test('Stripe statuses map to open, won or lost; only lost can be resolved by staff', () => {
    expect(disputeStatus('needs_response')).toBe('open')
    expect(disputeStatus('under_review')).toBe('open')
    expect(disputeStatus('won')).toBe('won')
    expect(disputeStatus('lost')).toBe('lost')
    expect(canResolve('lost', 'recovered')).toBe(true)
    expect(canResolve('lost', 'written_off')).toBe(true)
    for (const from of ['open', 'won', 'recovered', 'written_off'] as const) expect(canResolve(from, 'recovered')).toBe(false)
    expect(canResolve('lost', 'won')).toBe(false)
  })
  test('the seller view carries no Stripe ids or staff notes', () => {
    const dto = sellerDisputeDto({ id: 'sdp_1', stripe_dispute_id: 'dp_1', stripe_charge_id: 'ch_1', order_id: 'o', vendor_order_id: 'vo', shop_id: 's',
      amount_cents: 1, transferred_cents: 1, recovery_cents: 1, reason: 'fraudulent', status: 'lost', note: 'internal', resolved_by: null, resolved_at: null,
      created_at: '2026-12-17T00:00:00Z', updated_at: '2026-12-17T00:00:00Z' })
    expect(JSON.stringify(dto)).not.toMatch(/"dp_1"|ch_1|internal/)
  })
})

function memoryStore(rows: any[] = [], opts: { missing?: boolean; order?: boolean } = {}) {
  const audits: string[] = []
  const store: DisputeStore = {
    async orderForCharge(c) { if (opts.missing) throw Object.assign(new Error('missing'), { code: '42P01' }); return opts.order === false ? null : { id: 'ord_1' } },
    async shopOrders() { return [{ id: 'vo1', shop_id: 's1', total_cents: 3000, transferred_cents: 2700 }, { id: 'vo2', shop_id: 's2', total_cents: 1000, transferred_cents: 900 }] },
    async upsert(r) {
      const prior = rows.find(x => x.stripe_dispute_id === r.stripe_dispute_id && x.vendor_order_id === r.vendor_order_id)
      if (!prior) { rows.push({ ...r }); return true }
      if (prior.status === 'open' && r.status !== 'open') { prior.status = r.status; return true }
      return false
    },
    async audit(_a, action) { audits.push(action) },
  }
  return { store, rows, audits }
}

describe('dispute recorder', () => {
  let n = 0
  const uid = (p: string) => `${p}_${++n}`
  test('records each shop order share, then moves open rows to lost; replays change nothing', async () => {
    const m = memoryStore(), alerts: string[] = []
    const record = createDisputeRecorder(m.store, { uid, alert: (k) => alerts.push(k) })
    expect(await record({ id: 'dp_1', charge: 'ch_1', amount: 4000, currency: 'usd', status: 'needs_response', reason: 'fraudulent' }, false)).toBe('applied')
    expect(m.rows.map(r => [r.vendor_order_id, r.amount_cents, r.recovery_cents, r.status])).toEqual([['vo1', 3000, 2700, 'open'], ['vo2', 1000, 900, 'open']])
    expect(await record({ id: 'dp_1', charge: 'ch_1', amount: 4000, status: 'needs_response' }, false)).toBe('ignored')
    expect(await record({ id: 'dp_1', charge: { id: 'ch_1' }, amount: 4000, status: 'lost' }, false)).toBe('applied')
    expect(m.rows.map(r => r.status)).toEqual(['lost', 'lost'])
    expect(await record({ id: 'dp_1', charge: 'ch_1', amount: 4000, status: 'won' }, false)).toBe('ignored') // lost is not reopened by a stale event
    expect(alerts).toEqual(['dispute:dp_1:open', 'dispute:dp_1:lost'])
  })
  test('a dispute for an unknown charge is audited and ignored', async () => {
    const m = memoryStore([], { order: false })
    expect(await createDisputeRecorder(m.store, { uid })({ id: 'dp_2', charge: 'ch_x', amount: 5 }, false)).toBe('ignored')
    expect(m.rows).toHaveLength(0); expect(m.audits[0]).toMatch(/no matching order/)
  })
  test('malformed disputes are refused; a missing table asks Stripe to retry', async () => {
    const rec = createDisputeRecorder(memoryStore().store, { uid })
    await expect(rec({ id: 'x', charge: 'ch_1', amount: 1 }, false)).rejects.toMatchObject({ code: 'INVALID_STRIPE_EVENT' })
    await expect(rec({ id: 'dp_3', charge: 'ch_1', amount: 1.5 }, false)).rejects.toMatchObject({ code: 'INVALID_STRIPE_EVENT' })
    await expect(rec({ id: 'dp_3', charge: 'ch_1', amount: 1, currency: 'eur' }, false)).rejects.toMatchObject({ code: 'INVALID_STRIPE_EVENT' })
    await expect(createDisputeRecorder(memoryStore([], { missing: true }).store, { uid })({ id: 'dp_4', charge: 'ch_1', amount: 1 }, false))
      .rejects.toMatchObject({ status: 503, code: 'DISPUTES_UNAVAILABLE' })
  })
})

describe('dispute routes', () => {
  const row = (over: any = {}) => ({ id: 'sdp_1', stripe_dispute_id: 'dp_1', stripe_charge_id: 'ch_1', order_id: 'o1', vendor_order_id: 'vo1', shop_id: 's1', shop_name: 'Shop',
    amount_cents: 3000, transferred_cents: 2700, recovery_cents: 2700, reason: 'fraudulent', status: 'lost', note: '', resolved_by: null, resolved_at: null,
    created_at: '2026-12-17T00:00:00Z', updated_at: '2026-12-17T00:00:00Z', ...over })
  function fakeSql(state: { rows: any[]; missing?: boolean; perms?: string[] }) {
    const q: any = (strings: TemplateStringsArray, ...values: any[]) => strings.join('') === '' ? [] : run(strings, values)
    const run = async (strings: TemplateStringsArray, values: any[]) => {
      if (state.missing) throw Object.assign(new Error('missing'), { code: '42P01' })
      const text = strings.join('?')
      if (text.startsWith('select d.*')) return state.rows
      if (text.includes('to_recover')) return [{ to_recover: state.rows.filter(r => r.status === 'lost').reduce((a, r) => a + r.recovery_cents, 0), open: 0, lost: state.rows.filter(r => r.status === 'lost').length }]
      if (text.includes('for update')) return state.rows.filter(r => r.id === values[0])
      if (text.startsWith('update seller_disputes')) { const r = state.rows.find(x => x.id === values[3]); Object.assign(r, { status: values[0], note: values[1], resolved_by: values[2], resolved_at: '2026-12-17T01:00:00Z' }); return [r] }
      if (text.startsWith('select * from seller_disputes where shop_id')) return state.rows.filter(r => r.shop_id === values[0])
      return []
    }
    q.begin = async (fn: any) => fn(q)
    return q
  }
  function app(state: { rows: any[]; missing?: boolean; perms?: string[] }) {
    const r = new Router()
    disputeRoutes(r, async () => ({ sql: fakeSql(state),
      async requirePermission(_c, perm) { if (state.perms && !state.perms.includes(perm)) throw Object.assign(new Error('no'), { status: 403, code: 'FORBIDDEN' }); return { email: 'staff@voxbazaar.com' } },
      async requireSeller() { return { shop: { id: 's1' } } } }))
    const call = (method: string, path: string, body?: any) => { const hit = r.match(method, path.split("?")[0]) as any
      return hit.handler({ params: hit.params, query: new URLSearchParams(path.split('?')[1] || ''), body } as any) }
    return call
  }
  test('staff list disputes with the total still to recover', async () => {
    const out: any = await app({ rows: [row()] })('GET', '/api/admin/disputes')
    expect(out.available).toBe(true); expect(out.totals.toRecoverCents).toBe(2700); expect(out.disputes[0]).toMatchObject({ status: 'lost', recoveryCents: 2700, shop: { name: 'Shop' } })
  })
  test('a lost dispute can be marked recovered; written off needs a reason; other moves are refused', async () => {
    const state = { rows: [row(), row({ id: 'sdp_2', status: 'open' })] }
    const call = app(state)
    await expect(call('PATCH', '/api/admin/disputes/sdp_1', { status: 'written_off' })).rejects.toMatchObject({ status: 422 })
    expect(await call('PATCH', '/api/admin/disputes/sdp_1', { status: 'recovered', note: 'Reversed in Stripe' })).toMatchObject({ status: 'recovered', resolvedBy: 'staff@voxbazaar.com' })
    await expect(call('PATCH', '/api/admin/disputes/sdp_2', { status: 'recovered' })).rejects.toMatchObject({ status: 409, code: 'INVALID_TRANSITION' })
    await expect(call('PATCH', '/api/admin/disputes/sdp_1', { status: 'won' })).rejects.toMatchObject({ status: 422 })
    await expect(call('PATCH', '/api/admin/disputes/nope', { status: 'recovered' })).rejects.toMatchObject({ status: 404 })
  })
  test('resolving needs orders:refund', async () => {
    await expect(app({ rows: [row()], perms: ['orders:read'] })('PATCH', '/api/admin/disputes/sdp_1', { status: 'recovered' })).rejects.toMatchObject({ status: 403 })
  })
  test('the seller sees only the own shop, held payouts and no Stripe ids', async () => {
    const out: any = await app({ rows: [row(), row({ id: 'sdp_9', shop_id: 's2' })] })('GET', '/api/seller/disputes')
    expect(out.payoutsHeld).toBe(true); expect(out.disputes).toHaveLength(1); expect(JSON.stringify(out)).not.toMatch(/"dp_1"|ch_1/)
  })
  test('before migration 0024 the lists are empty and resolving answers 503', async () => {
    const call = app({ rows: [], missing: true })
    expect(await call('GET', '/api/admin/disputes')).toMatchObject({ available: false, disputes: [] })
    expect(await call('GET', '/api/seller/disputes')).toMatchObject({ available: false, payoutsHeld: false })
    await expect(call('PATCH', '/api/admin/disputes/sdp_1', { status: 'recovered' })).rejects.toMatchObject({ status: 503 })
  })
})
