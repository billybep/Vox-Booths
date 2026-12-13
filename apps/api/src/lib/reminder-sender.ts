// Sends due Bazaar Day reminders (migration 0018). Runs inside the API process once a minute (index.ts); several API
// instances may run it at the same time. Which reminder is due is decided by reminderDue() alone; each email is then
// claimed with one conditional UPDATE of its "sent" stamp, and only the instance whose UPDATE returned the row sends it,
// so a reminder is emailed at most once. A provider failure is logged and not retried (a late reminder is worse than
// none). Logs carry counts only: never an address, name or Bazaar Day.
import type { SQL } from 'bun'
import { reminderDue, reminderMail, REMINDER_WINDOWS, type ReminderKind } from './follows'

export interface ReminderRunReport { event: 'bazaar_reminders_run'; candidates: number; sent: number; skipped: number; failed: number }
export type SendMail = (to: string, subject: string, html: string) => Promise<void>

export async function sendDueReminders(sql: SQL, opts: { now?: Date; webUrl: string; send: SendMail }): Promise<ReminderRunReport> {
  const q = sql as any
  const now = opts.now ?? new Date()
  const report: ReminderRunReport = { event: 'bazaar_reminders_run', candidates: 0, sent: 0, skipped: 0, failed: 0 }
  const earliest = new Date(now.getTime() + REMINDER_WINDOWS.starting.until), latest = new Date(now.getTime() + REMINDER_WINDOWS.dayBefore.from)
  const rows = await q`select r.user_id, r.event_id, r.created_at, r.day_before_sent_at, r.starting_sent_at, u.email,
      e.slug, e.name, e.starts_at, e.time_zone, e.status
    from bazaar_reminders r join users u on u.id = r.user_id join bazaar_events e on e.id = r.event_id
    where r.starting_sent_at is null and e.status = 'published' and u.status = 'active'
      and e.starts_at > ${earliest} and e.starts_at <= ${latest}
    order by e.starts_at, r.created_at limit 500`
  report.candidates = rows.length
  for (const r of rows as any[]) {
    const kind = reminderDue({ createdAt: new Date(r.created_at), dayBeforeSentAt: r.day_before_sent_at, startingSentAt: r.starting_sent_at },
      { startsAt: new Date(r.starts_at), status: r.status }, now)
    if (!kind) { report.skipped++; continue }
    if (!(await claim(q, r.user_id, r.event_id, kind, now))) { report.skipped++; continue }
    try {
      const followedBooths = [...await q`select s.name, s.slug from shop_follows f
        join event_booths b on b.shop_id = f.shop_id and b.event_id = ${r.event_id} and b.status = 'claimed'
        join shops s on s.id = f.shop_id
        where f.user_id = ${r.user_id} and s.status = 'approved' order by s.name limit 6`]
      const [subject, html] = reminderMail({ kind, webUrl: opts.webUrl, followedBooths,
        day: { slug: r.slug, name: r.name, startsAt: new Date(r.starts_at), timeZone: r.time_zone } })
      await opts.send(r.email, subject, html)
      report.sent++
    } catch { report.failed++ }
  }
  return report
}

async function claim(q: any, userId: string, eventId: string, kind: ReminderKind, now: Date) {
  const rows = kind === 'starting'
    ? await q`update bazaar_reminders set starting_sent_at = ${now}
        where user_id = ${userId} and event_id = ${eventId} and starting_sent_at is null returning 1`
    : await q`update bazaar_reminders set day_before_sent_at = ${now}
        where user_id = ${userId} and event_id = ${eventId} and day_before_sent_at is null and starting_sent_at is null returning 1`
  return rows.length === 1
}

/** Starts the once-a-minute sender. Off with REMINDERS=off. A failed run (database down, table missing) is retried next minute and logged once per outage. */
export function startReminderLoop(sql: SQL, opts: { webUrl: string; send: SendMail; intervalMs?: number; log?: (line: Record<string, unknown>) => void }) {
  const log = opts.log ?? ((line) => console.log(JSON.stringify(line)))
  let running = false, failing = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const report = await sendDueReminders(sql, opts)
      if (failing) log({ event: 'bazaar_reminders_recovered' })
      failing = false
      if (report.sent || report.failed) log({ ...report })
    } catch {
      // Logged once per outage (for example before migration 0018 is applied), not every minute.
      if (!failing) log({ event: 'bazaar_reminders_run_failed' })
      failing = true
    } finally { running = false }
  }
  const timer = setInterval(tick, opts.intervalMs ?? 60_000)
  ;(timer as any).unref?.()
  return () => clearInterval(timer)
}
