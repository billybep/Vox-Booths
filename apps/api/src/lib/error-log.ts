// Logging for errors no route handled. It never writes an error object, its message or a database error's detail,
// query or parameters: PostgreSQL's "Failing row contains (...)" detail can hold password hashes and seller addresses,
// and messages often interpolate request values. Only allow-listed fields are logged, as one JSON line.

const SQLSTATE = /^[0-9A-Z]{5}$/
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const MAX_FRAMES = 12

/** SQLSTATE of a database error, or undefined. Bun SQL reports it as `errno`; node-postgres style drivers as `code`. */
export function sqlStateOf(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const e = error as Record<string, unknown>
  for (const field of ['errno', 'sqlState', 'sqlstate']) if (typeof e[field] === 'string' && SQLSTATE.test(e[field] as string)) return e[field] as string
  // `code` is also used by Node system errors (e.g. EPIPE), so it counts only on an error that looks like a server error.
  if (typeof e.code === 'string' && SQLSTATE.test(e.code) && (typeof e.severity === 'string' || typeof e.routine === 'string')) return e.code
  return undefined
}

// A stack frame: optional whitespace, "at ", and a code location ending in :line:col (or "native" / "<anonymous>").
const FRAME = /^\s*at\s.*(?::\d+:\d+\)?|\(native\)|<anonymous>\)?)$/
/**
 * Stack frames only. A stack starts with "Name: message", and a message can span several lines and contain user data, so
 * every line before the first frame is dropped, and after it only frame-shaped lines are kept. A message line that merely
 * starts with "at " but has no code location is not a frame. No frame at all means no stack is logged.
 */
function framesOnly(stack: unknown): string[] {
  if (typeof stack !== 'string') return []
  const lines = stack.split('\n'), first = lines.findIndex((line) => FRAME.test(line))
  if (first < 0) return []
  return lines.slice(first).filter((line) => FRAME.test(line)).map((line) => line.trim()).slice(0, MAX_FRAMES)
}

export function unhandledErrorRecord(method: string, path: string, error: unknown): Record<string, unknown> {
  const sqlState = sqlStateOf(error)
  if (sqlState) {
    const e = error as Record<string, unknown>
    const message = typeof e.message === 'string' ? e.message : ''
    const constraint = typeof e.constraint === 'string' ? e.constraint : typeof e.constraint_name === 'string' ? e.constraint_name : null
    // `code` is the documented VBX_* prefix of a database-function error (a fixed token), never the message itself.
    return { event: 'unhandled_database_error', method, path, sqlState, code: /^VBX_[A-Z_]+/.exec(message)?.[0] ?? null, constraint }
  }
  if (error instanceof Error) {
    return { event: 'unhandled_error', method, path, name: SAFE_NAME.test(error.name) ? error.name : 'Error', stack: framesOnly(error.stack) }
  }
  return { event: 'unhandled_error', method, path, name: `non-error ${typeof error}`, stack: [] }
}

export function logUnhandledError(method: string, path: string, error: unknown) {
  const record = unhandledErrorRecord(method, path, error)
  console.error(JSON.stringify(record))
  // Optional chat alert (lib/alerts.ts, ALERT_WEBHOOK_URL); fire and forget, never affects the response.
  void import('./alerts').then(({ alerter, errorAlertText }) => alerter().alert(`${record.event}:${method} ${path}`, errorAlertText(record))).catch(() => {})
}
