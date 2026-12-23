// Scheduler for the operator jobs (src/jobs/*). Each run starts the job's own script with --run in a child process, so
// every safety check inside those scripts stays exactly as it is, a crash cannot take the scheduler down, and two runs
// of one job never overlap. It only starts when an operator runs `bun src/jobs/scheduler.ts --loop` (for example as a
// separate Railway service); the API never starts it. SCHEDULER_JOBS chooses the jobs (default: all that apply).

export interface ScheduledJob { name: string; script: string; args: string[]; everyMs: number; enabled: (env: Record<string, string | undefined>) => boolean }
export type RunResult = { code: number; ms: number }
export type Spawn = (script: string, args: string[]) => Promise<RunResult>

const MIN = 60_000
export const JOBS: ScheduledJob[] = [
  { name: 'expire-checkouts', script: 'src/jobs/expire-checkout-reservations.ts', args: ['--run', '--limit=25'], everyMs: 5 * MIN, enabled: () => true },
  { name: 'recover-transfers', script: 'src/jobs/recover-transfers.ts', args: ['--run', '--limit=25'], everyMs: 15 * MIN, enabled: () => true },
  { name: 'recover-refunds', script: 'src/jobs/recover-refunds.ts', args: ['--run', '--limit=25'], everyMs: 15 * MIN, enabled: () => true },
  { name: 'monitor-payments', script: 'src/jobs/monitor-payments.ts', args: ['--run'], everyMs: 15 * MIN, enabled: (e) => e.PAYMENT_MONITOR_ENABLED === 'true' },
]

/** The jobs to schedule: SCHEDULER_JOBS (comma list of names) or every job whose own switch is on. Unknown names throw. */
export function selectJobs(env: Record<string, string | undefined>, jobs = JOBS) {
  const raw = (env.SCHEDULER_JOBS || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!raw.length) return jobs.filter((j) => j.enabled(env))
  const unknown = raw.filter((n) => !jobs.some((j) => j.name === n))
  if (unknown.length) throw new Error(`Unknown SCHEDULER_JOBS: ${unknown.join(', ')}. Known: ${jobs.map((j) => j.name).join(', ')}`)
  return jobs.filter((j) => raw.includes(j.name) && j.enabled(env))
}

/** One tick: starts every due job that is not still running. Returns the names it started. */
export function createScheduler(jobs: ScheduledJob[], spawn: Spawn, hooks: { now?: () => number; log?: (e: Record<string, unknown>) => void; onFailure?: (job: string, code: number) => void } = {}) {
  const now = hooks.now ?? Date.now, log = hooks.log ?? ((e) => console.log(JSON.stringify(e)))
  const lastStart = new Map<string, number>(), running = new Set<string>(), failures = new Map<string, number>()
  const pending = new Set<Promise<void>>()
  return {
    tick() {
      const t = now(), started: string[] = []
      for (const job of jobs) {
        if (running.has(job.name)) continue
        const last = lastStart.get(job.name)
        if (last !== undefined && t - last < job.everyMs) continue
        lastStart.set(job.name, t); running.add(job.name); started.push(job.name)
        const p = spawn(job.script, job.args).catch(() => ({ code: -1, ms: 0 })).then((r) => {
          running.delete(job.name)
          log({ event: 'scheduled_job', job: job.name, code: r.code, ms: r.ms })
          // 0 = done, 2 = degraded but handled (job contract); anything else counts as a failure.
          if (r.code === 0 || r.code === 2) failures.set(job.name, 0)
          else { const n = (failures.get(job.name) ?? 0) + 1; failures.set(job.name, n); hooks.onFailure?.(job.name, n) }
        })
        pending.add(p); void p.finally(() => pending.delete(p))
      }
      return started
    },
    idle: () => Promise.all([...pending]).then(() => undefined),
    isRunning: (name: string) => running.has(name),
  }
}
