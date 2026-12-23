// Scheduler (lib/scheduler.ts) and operator alerts (lib/alerts.ts). Fake clock, fake child processes, fake webhook.
import { describe, expect, test } from 'bun:test'
import { createScheduler, JOBS, selectJobs, type ScheduledJob } from '../src/lib/scheduler'
import { createAlerter, errorAlertText, readAlertConfig } from '../src/lib/alerts'
import { unhandledErrorRecord } from '../src/lib/error-log'

describe('scheduler', () => {
  test('default jobs follow their own switches; SCHEDULER_JOBS limits them; unknown names fail', () => {
    expect(selectJobs({}).map((j) => j.name)).toEqual(['expire-checkouts', 'recover-transfers', 'recover-refunds'])
    expect(selectJobs({ PAYMENT_MONITOR_ENABLED: 'true' }).map((j) => j.name)).toContain('monitor-payments')
    expect(selectJobs({ SCHEDULER_JOBS: 'recover-refunds' }).map((j) => j.name)).toEqual(['recover-refunds'])
    expect(selectJobs({ SCHEDULER_JOBS: 'monitor-payments' })).toEqual([])
    expect(() => selectJobs({ SCHEDULER_JOBS: 'drop-tables' })).toThrow(/Unknown SCHEDULER_JOBS/)
    for (const j of JOBS) expect(j.args).toContain('--run')
  })

  test('runs each job on its interval, never twice at once, and reports failures', async () => {
    let t = 0
    const jobs: ScheduledJob[] = [{ name: 'a', script: 'a.ts', args: ['--run'], everyMs: 1000, enabled: () => true }]
    const calls: string[] = [], failures: [string, number][] = []
    let release: (r: { code: number; ms: number }) => void = () => {}
    const spawn = (s: string) => { calls.push(s); return new Promise<{ code: number; ms: number }>((r) => { release = r }) }
    const s = createScheduler(jobs, spawn, { now: () => t, log: () => {}, onFailure: (j, n) => failures.push([j, n]) })
    expect(s.tick()).toEqual(['a'])
    t = 5000; expect(s.tick()).toEqual([]) // still running
    release({ code: 1, ms: 5 }); await s.idle()
    expect(failures).toEqual([['a', 1]])
    t = 5500; expect(s.tick()).toEqual(['a'])
    release({ code: 0, ms: 5 }); await s.idle()
    t = 6000; expect(s.tick()).toEqual([]) // not due yet
    t = 6600; expect(s.tick()).toEqual(['a'])
    release({ code: 2, ms: 5 }); await s.idle()
    expect(failures.length).toBe(1)
    expect(calls).toEqual(['a.ts', 'a.ts', 'a.ts'])
  })
})

describe('alerts', () => {
  test('off without a URL, refuses http, reads https', () => {
    expect(readAlertConfig({})).toBeNull()
    expect(readAlertConfig({ ALERT_WEBHOOK_URL: 'http://hooks.example.test/x' })).toBeNull()
    expect(readAlertConfig({ ALERT_WEBHOOK_URL: 'https://hooks.example.test/x' })?.url).toBe('https://hooks.example.test/x')
  })

  test('rate limits the same alert and the hourly total, and never throws', async () => {
    let t = 0
    const sent: any[] = []
    const a = createAlerter({ url: 'https://hooks.example.test/x', service: 'API' }, { now: () => t, fetch: async (_u, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 } } })
    expect(await a.alert('k', 'boom')).toBe(true)
    expect(await a.alert('k', 'boom')).toBe(false)
    t = 11 * 60_000; expect(await a.alert('k', 'boom')).toBe(true)
    for (let i = 0; i < 40; i++) await a.alert('k' + i, 'x')
    expect(sent.length).toBe(30)
    expect(sent[0]).toEqual({ text: '[API] boom', content: '[API] boom' })
    const broken = createAlerter({ url: 'https://hooks.example.test/x', service: 'API' }, { fetch: async () => { throw new Error('down') } })
    expect(await broken.alert('k', 'x')).toBe(false)
    expect(await createAlerter(null).alert('k', 'x')).toBe(false)
  })

  test('alert text holds only allow-listed fields, never the error message', () => {
    const secret = 'password=hunter2 card 4242'
    const db = Object.assign(new Error('VBX_STOCK_CONFLICT ' + secret), { errno: '23514', constraint: 'products_stock_check' })
    const text1 = errorAlertText(unhandledErrorRecord('POST', '/api/orders', db))
    expect(text1).toBe('Unhandled database error 23514 VBX_STOCK_CONFLICT (products_stock_check) on POST /api/orders')
    const text2 = errorAlertText(unhandledErrorRecord('GET', '/api/x', new TypeError(secret)))
    expect(text2).toBe('Unhandled error TypeError on GET /api/x')
    for (const t of [text1, text2]) expect(t).not.toContain('hunter2')
  })
})
