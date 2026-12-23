/**
 * Local-time helpers for lightweight reminders. No external dependencies.
 *
 * Reminder times are wall-clock `HH:mm` in the engine host's local time zone,
 * matching how the built-in DSH schedules behave: a reminder belongs to the
 * machine running the engine, not to the phone displaying it.
 */

export const REPEATS = Object.freeze(['once', 'daily', 'weekday'])

/** Whether `value` is one of the supported repeat modes. */
export function isRepeat(value) {
  return typeof value === 'string' && REPEATS.includes(value)
}

/** Parse `HH:mm` (24-hour, 1-2 digit hour accepted) into `{ hour, minute }`, or null. */
export function parseTime(value) {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (match === null) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return { hour, minute }
}

/** Normalize `H:mm` / `HH:mm` to zero-padded `HH:mm`, or null when invalid. */
export function normalizeTime(value) {
  const parsed = parseTime(value)
  if (parsed === null) return null
  return `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`
}

/**
 * First occurrence of `time` strictly after `afterMs` for the given repeat mode.
 *
 * - `once`: today if still ahead, otherwise tomorrow (same wall-clock time).
 * - `daily`: next day boundary is at most 24 hours away.
 * - `weekday`: Monday–Friday only; Friday evening rolls over to Monday.
 *
 * @param {string} time `HH:mm`
 * @param {'once'|'daily'|'weekday'} repeat
 * @param {number} afterMs epoch milliseconds
 * @returns {number|null} epoch milliseconds, or null for invalid input
 */
export function nextOccurrence(time, repeat, afterMs) {
  const parsed = parseTime(time)
  if (parsed === null || !isRepeat(repeat) || !Number.isFinite(afterMs)) return null
  const start = new Date(afterMs)
  for (let offset = 0; offset < 370; offset++) {
    const candidate = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, parsed.hour, parsed.minute, 0, 0)
    if (candidate.getTime() <= afterMs) continue
    if (repeat === 'weekday') {
      const day = candidate.getDay()
      if (day === 0 || day === 6) continue
    }
    return candidate.getTime()
  }
  return null
}

const pad = (value) => String(value).padStart(2, '0')

/** `HH:mm` in local time. */
export function formatClock(ms) {
  const date = new Date(ms)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** `YYYY-MM-DD HH:mm` in local time (used in tool results for the model). */
export function formatDateTime(ms) {
  const date = new Date(ms)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Local calendar day difference between two instants (DST-safe). */
function dayOffset(ms, nowMs) {
  const left = new Date(ms)
  const right = new Date(nowMs)
  const a = new Date(left.getFullYear(), left.getMonth(), left.getDate()).getTime()
  const b = new Date(right.getFullYear(), right.getMonth(), right.getDate()).getTime()
  return Math.round((a - b) / 86_400_000)
}

/** Human label for a reminder time relative to `nowMs`: `今天 08:30` / `明天 08:30` / `12-24 08:30`. */
export function formatWhen(ms, nowMs, locale = 'zh') {
  if (!Number.isFinite(ms)) return ''
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const offset = dayOffset(ms, nowMs)
  const clock = formatClock(ms)
  if (offset === 0) return `${en ? 'today' : '今天'} ${clock}`
  if (offset === 1) return `${en ? 'tomorrow' : '明天'} ${clock}`
  if (offset === -1) return `${en ? 'yesterday' : '昨天'} ${clock}`
  const date = new Date(ms)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}

/** Clip text to at most `max` Unicode code points, appending an ellipsis when cut. */
export function clipChars(value, max) {
  const chars = [...String(value ?? '')]
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join('')}…` : chars.join('')
}
