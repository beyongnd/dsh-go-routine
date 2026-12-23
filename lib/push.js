/**
 * Optional outbound delivery for fired reminders.
 *
 * DSH Go plugins cannot post system notifications themselves, so a reminder
 * that fires while the app is closed only reaches the phone when the user
 * configures a delivery channel:
 *
 * - `ntfy`    POST plain text to a topic URL (Android / iOS / self-hosted)
 * - `bark`    POST JSON to `https://api.day.app/<key>` (iOS)
 * - `webhook` POST JSON to any URL (own relay, bot gateway, …)
 *
 * Delivery never throws and never blocks the scheduler: failures are logged
 * and reported as `{ sent: false, reason }`.
 * @module dsh-go-routine/push
 */

export const PUSH_PROVIDERS = Object.freeze(['off', 'ntfy', 'bark', 'webhook'])
const DEFAULT_TIMEOUT_MS = 5000
const MAX_TEXT_CHARS = 240

/** Whether `value` is a supported push provider name. */
export function isPushProvider(value) {
  return typeof value === 'string' && PUSH_PROVIDERS.includes(value)
}

function clip(value, max) {
  const chars = [...String(value ?? '').replace(/\s+/g, ' ').trim()]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

/** Normalize the reminder payload shared by every provider. */
export function normalizeReminder(info) {
  return {
    id: typeof info?.id === 'string' ? info.id : '',
    text: clip(info?.text || '提醒时间到了', MAX_TEXT_CHARS),
    time: Number.isFinite(info?.time) ? info.time : Date.now(),
  }
}

/**
 * @param {{
 *   provider?: string,
 *   url?: string,
 *   fetchImpl?: typeof fetch,
 *   logger?: object,
 *   timeoutMs?: number,
 * }} options
 */
export function createPusher(options = {}) {
  const provider = isPushProvider(options.provider) ? options.provider : 'off'
  const url = typeof options.url === 'string' ? options.url.trim() : ''
  const fetchImpl = 'fetchImpl' in options ? options.fetchImpl : globalThis.fetch
  const logger = options.logger ?? null
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  let disabledReason = ''
  if (provider !== 'off') {
    if (!/^https?:\/\//i.test(url)) disabledReason = 'pushUrl 必须是 http(s) 地址'
    else if (typeof fetchImpl !== 'function') disabledReason = '当前运行时没有可用的 fetch'
  }

  /** Build the HTTP request for one reminder. Exposed for tests and docs. */
  function build(info) {
    const payload = normalizeReminder(info)
    if (provider === 'ntfy') {
      return {
        url,
        init: {
          method: 'POST',
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            // ntfy headers must stay ASCII; the Chinese text goes in the body.
            'Title': 'DSH reminder',
            'Priority': 'high',
            'Tags': 'alarm_clock',
          },
          body: `${payload.text}\n— DSH 定时提醒`,
        },
      }
    }
    if (provider === 'bark') {
      return {
        url: url.replace(/\/+$/, ''),
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ title: 'DSH 提醒', body: payload.text, group: 'dsh-go-routine' }),
        },
      }
    }
    return {
      url,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ source: 'dsh-go-routine', kind: 'reminder', id: payload.id, text: payload.text, time: payload.time }),
      },
    }
  }

  return {
    provider,
    get enabled() { return provider !== 'off' && disabledReason === '' },
    get disabledReason() { return disabledReason },
    build,
    /**
     * Deliver one reminder. Never rejects.
     * @returns {Promise<{sent: boolean, reason?: string}>}
     */
    async notify(info) {
      if (provider === 'off') return { sent: false, reason: 'off' }
      if (disabledReason !== '') return { sent: false, reason: disabledReason }
      try {
        const request = build(info)
        const init = { ...request.init }
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          init.signal = AbortSignal.timeout(timeoutMs)
        }
        const response = await fetchImpl(request.url, init)
        try { response?.body?.cancel?.() } catch { /* body already used or not cancellable */ }
        if (response && response.ok === false) {
          logger?.warn?.(`[dsh-go-routine] push failed: HTTP ${response.status}`)
          return { sent: false, reason: `HTTP ${response.status}` }
        }
        return { sent: true }
      } catch (error) {
        logger?.warn?.(`[dsh-go-routine] push failed: ${error?.message ?? error}`)
        return { sent: false, reason: 'network' }
      }
    },
  }
}
