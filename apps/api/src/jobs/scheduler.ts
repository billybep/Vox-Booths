// Runs the operator jobs on a timer (lib/scheduler.ts). Start it on purpose, e.g. as a separate Railway service with
// the same variables as the API:   bun src/jobs/scheduler.ts --loop
// SCHEDULER_JOBS=expire-checkouts,recover-transfers,... limits the jobs; failures are logged and, with ALERT_WEBHOOK_URL,
// sent as a chat alert. The mail worker keeps its own loop and database role (docs/MAIL_WORKER_RUNBOOK.md).
import { createScheduler, selectJobs } from '../lib/scheduler'
import { alerter } from '../lib/alerts'

if (!process.argv.includes('--loop')) {
  console.log('Usage: bun src/jobs/scheduler.ts --loop   (SCHEDULER_JOBS optional). Starts the operator jobs on a timer.')
} else {
  const jobs = selectJobs(process.env)
  console.log(JSON.stringify({ event: 'scheduler_start', jobs: jobs.map((j) => `${j.name} every ${j.everyMs / 60_000} min`) }))
  const spawn = async (script: string, args: string[]) => {
    const t = Date.now()
    const child = Bun.spawn(['bun', script, ...args], { stdout: 'inherit', stderr: 'inherit', env: process.env })
    const timer = setTimeout(() => child.kill(), 10 * 60_000)
    const code = await child.exited
    clearTimeout(timer)
    return { code, ms: Date.now() - t }
  }
  const scheduler = createScheduler(jobs, spawn, {
    onFailure: (job, n) => { if (n === 1 || n % 4 === 0) void alerter().alert(`job:${job}`, `Scheduled job ${job} failed (${n} in a row). Check the scheduler logs.`) },
  })
  scheduler.tick()
  const interval = setInterval(() => scheduler.tick(), 30_000)
  const stop = async () => { clearInterval(interval); await scheduler.idle(); process.exit(0) }
  process.on('SIGTERM', stop); process.on('SIGINT', stop)
}
export {}
