// Follow a maker and Bazaar Day reminders (migration 0018). Pure helpers: when a reminder is due, its email, and the
// "Add to calendar" file. The routes are in routes/follows.ts; the sender in lib/reminder-sender.ts.
import { html, joinHtml, mailLayout, safeHtml } from './mail-html'

const HOUR = 3_600_000, MINUTE = 60_000

/**
 * Reminder windows, relative to the Bazaar Day's start:
 * - day_before: from 24 h before until 2 h before, only for reminders set at least 24 h ahead (someone who taps
 *   "Remind me" the evening before gets the starting reminder only, not a "tomorrow" email a minute later).
 * - starting: from 15 min before until 30 min after the start (a sender that was down catches up, but nobody is told a
 *   day "is starting" hours into it).
 * A reminder whose starting email was sent never gets a day_before email.
 */
export const REMINDER_WINDOWS = {
  dayBefore: { from: 24 * HOUR, until: 2 * HOUR },
  starting: { from: 15 * MINUTE, until: -30 * MINUTE },
} as const

export type ReminderKind = 'day_before' | 'starting'

export function reminderDue(r: { createdAt: Date; dayBeforeSentAt: Date | null; startingSentAt: Date | null },
  day: { startsAt: Date; status: string }, now: Date): ReminderKind | null {
  if (day.status !== 'published' || r.startingSentAt) return null
  const lead = day.startsAt.getTime() - now.getTime()
  const { dayBefore, starting } = REMINDER_WINDOWS
  if (lead <= starting.from && lead > starting.until) return 'starting'
  if (!r.dayBeforeSentAt && lead <= dayBefore.from && lead > dayBefore.until && day.startsAt.getTime() - r.createdAt.getTime() >= dayBefore.from) return 'day_before'
  return null
}

/** "Saturday, December 19 at 10 AM ET" in the Bazaar Day's own time zone. */
export function whenLabel(startsAt: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
    .formatToParts(startsAt)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const minute = get('minute'), time = `${get('hour')}${minute && minute !== '00' ? ':' + minute : ''} ${get('dayPeriod')}`
  return `${get('weekday')}, ${get('month')} ${get('day')} at ${time} ${zoneAbbreviation(get('timeZoneName'))}`
}
// Intl gives EST/EDT, CST/CDT, ...; shoppers read ET, CT, MT, PT.
const zoneAbbreviation = (name: string) => (/^[ECMP][SD]T$/.test(name) ? name[0] + 'T' : name)

export interface ReminderMailInput {
  kind: ReminderKind
  day: { slug: string; name: string; startsAt: Date; timeZone: string }
  /** Shops the member follows that have a booth at this Bazaar Day (at most a few). */
  followedBooths: { name: string; slug: string }[]
  webUrl: string
}

export function reminderMail({ kind, day, followedBooths, webUrl }: ReminderMailInput): [subject: string, html: string] {
  const link = `${webUrl}/bazaar-days/${encodeURIComponent(day.slug)}`
  const manage = `${webUrl}/account/following`
  const when = whenLabel(day.startsAt, day.timeZone)
  const subject = kind === 'starting' ? `${day.name} is starting now` : `${day.name} is tomorrow`
  const title = kind === 'starting' ? 'The booths are opening' : 'See you tomorrow at the Bazaar'
  const shops = followedBooths.map((s) => html`<a href="${webUrl}/shop/${encodeURIComponent(s.slug)}">${s.name}</a>`)
  const body = joinHtml([
    html`<p><b>${day.name}</b> starts ${when}.</p>`,
    shops.length ? html`<p>Makers you follow have a booth:<br>${safeHtml(joinHtml(shops, '<br>'))}</p>` : html``,
    html`<p><a href="${link}">${kind === 'starting' ? 'Walk the booths' : 'See who has a booth'}</a></p>`,
    html`<p style="color:#4E5F78;font-size:13px">You asked us to remind you about this Bazaar Day. <a href="${manage}">Manage reminders</a></p>`,
  ])
  return [subject, mailLayout(title, body, webUrl)]
}

// ---------------- Add to calendar (RFC 5545) ----------------
const icsTime = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const icsText = (value: string) => value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
/** Lines longer than 75 octets are folded (a CRLF and one space), as RFC 5545 §3.1 asks. */
function fold(line: string) {
  const bytes = new TextEncoder().encode(line)
  if (bytes.length <= 75) return line
  const out: string[] = []
  let current = ''
  for (const ch of line) {
    if (new TextEncoder().encode(current + ch).length > (out.length ? 74 : 75)) { out.push(current); current = '' }
    current += ch
  }
  out.push(current)
  return out.join('\r\n ')
}

export function bazaarDayIcs(day: { id: string; slug: string; name: string; theme: string | null; startsAt: Date; endsAt: Date; status: string }, webUrl: string, now = new Date()) {
  const url = `${webUrl}/bazaar-days/${encodeURIComponent(day.slug)}`
  const description = [day.theme, `Walk the booths: ${url}`].filter(Boolean).join('\n')
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//VoxBooths//Bazaar Day//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${day.id}@voxbooths.com`,
    `DTSTAMP:${icsTime(now)}`,
    `DTSTART:${icsTime(day.startsAt)}`,
    `DTEND:${icsTime(day.endsAt)}`,
    `SUMMARY:${icsText(`${day.name} · VoxBooths Bazaar Day`)}`,
    `DESCRIPTION:${icsText(description)}`,
    `URL:${url}`,
    'LOCATION:Online at VoxBooths',
    `STATUS:${day.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(day.name)}`, 'TRIGGER:-PT15M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}
