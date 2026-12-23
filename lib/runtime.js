/**
 * Reminder runtime: ticking, firing, acknowledgement and subscribers.
 *
 * The runtime is a plain object with explicit dependencies (store, pusher,
 * clock) so unit tests drive it with a fake clock and no timers. On the host
 * it is started once from `apply()` through `ctx.effect()` and stopped on
 * dispose; its interval is `unref()`ed so it never keeps the engine alive.
 *
 * Execution model (see docs/VERIFICATION.md and README for the honest bounds):
 * - A due reminder fires when the engine process is running and a tick sees
 *   `nextAt <= now`. There is no wake-up API and no background service: if the
 *   engine is stopped or suspended, nothing fires.
 * - Occurrences missed by no more than `catchUpMs` (default 5 minutes) still
 *   fire on the next tick (e.g. after a brief suspend); older missed
 *   occurrences are recorded as `missed` and skipped so a recurring reminder
 *   never floods the strip after a long shutdown.
 * - Firing never calls a model. It queues the reminder as pending (native
 *   strip / panel) and, when a push channel is configured, POSTs it once.
 * @module dsh-go-routine/runtime
 */

export function createRuntime(options) {
  const store = options.store
  const pusher = options.pusher ?? null
  const now = options.now ?? (() => Date.now())
  const tickMs = Number.isFinite(options.tickMs) && options.tickMs >= 1000 ? options.tickMs : 20_000
  const catchUpMs = Number.isFinite(options.catchUpMs) && options.catchUpMs >= 0 ? options.catchUpMs : 5 * 60 * 1000
  const logger = options.logger ?? null
  const onTick = typeof options.onTick === 'function' ? options.onTick : null

  const listeners = new Set()
  let timer = null
  let disposed = false
  let lastPush = null

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        logger?.warn?.(`[dsh-go-routine] listener failed: ${error?.message ?? error}`)
      }
    }
  }

  function activeChannel() {
    return pusher !== null && pusher.enabled === true ? pusher : null
  }

  function fire(reminder, at) {
    const updated = store.markFired(reminder.id)
    if (updated === null) return null
    lastPush = null
    emit()
    const channel = activeChannel()
    if (channel !== null) {
      Promise.resolve()
        .then(() => channel.notify({ id: updated.id, text: updated.text, time: at }))
        .then(
          (result) => {
            lastPush = { at, ok: result?.sent === true, reason: result?.reason ?? '', text: updated.text }
            if (lastPush.ok !== true) logger?.warn?.(`[dsh-go-routine] push failed: ${lastPush.reason || 'unknown'}`)
            emit()
          },
          (error) => {
            lastPush = { at, ok: false, reason: 'network', text: updated.text }
            logger?.warn?.(`[dsh-go-routine] push failed: ${error?.message ?? error}`)
            emit()
          },
        )
    }
    return updated
  }

  /** Fire or skip everything due at `at`; returns how many fired / were skipped. */
  function processDue(at) {
    let fired = 0
    let missed = 0
    for (const reminder of store.due()) {
      const lateBy = at - reminder.nextAt
      if (Number.isFinite(lateBy) && lateBy <= catchUpMs) {
        fire(reminder, at)
        fired += 1
      } else {
        store.markMissed(reminder.id)
        missed += 1
      }
    }
    if (missed > 0) emit()
    return { fired, missed }
  }

  function resolveKey(key) {
    const wanted = typeof key === 'string' ? key.trim() : ''
    if (wanted === '') return { reminder: null, error: '缺少提醒 id' }
    // Include finished one-shot reminders: a fired once-reminder is `done` but
    // still waiting in the pending queue to be acknowledged.
    const list = store.allReminders()
    const exact = list.filter(reminder => reminder.id === wanted)
    if (exact.length === 1) return { reminder: exact[0], error: '' }
    const prefixed = list.filter(reminder => reminder.id.startsWith(wanted))
    if (prefixed.length === 1) return { reminder: prefixed[0], error: '' }
    if (prefixed.length > 1) return { reminder: null, error: `id 前缀 ${wanted} 匹配到多条提醒` }
    return { reminder: null, error: `未找到提醒 ${wanted}` }
  }

  const runtime = {
    /** Subscribe to every state change (fired, missed, added, removed, acknowledged, push result). */
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    /** Current state the native surfaces render from. */
    snapshot() {
      return {
        now: now(),
        reminders: store.activeReminders(),
        pending: store.pending(),
        history: store.history().slice(0, 6),
        push: {
          enabled: activeChannel() !== null,
          provider: pusher?.provider ?? 'off',
          reason: pusher?.disabledReason ?? '',
        },
        lastPush,
        saveError: store.saveError,
      }
    },

    /** Add one reminder; returns the store result (`{ok, reminder}` or `{ok:false, message}`). */
    add(input) {
      const result = store.add(input)
      if (result.ok) emit()
      return result
    },

    /** Resolve an id or unique prefix to an active reminder. */
    resolve(key) {
      return resolveKey(key)
    },

    /** Remove a reminder by id or unique prefix. */
    removeByKey(key) {
      const resolved = resolveKey(key)
      if (resolved.reminder === null) return { ok: false, error: resolved.error }
      const removed = store.remove(resolved.reminder.id)
      if (removed === null) return { ok: false, error: '提醒已不存在' }
      emit()
      return { ok: true, reminder: removed }
    },

    /** Acknowledge one fired reminder by id or unique prefix. */
    ackByKey(key) {
      const resolved = resolveKey(key)
      if (resolved.reminder === null) return { ok: false, error: resolved.error }
      const changed = store.ack(resolved.reminder.id)
      if (!changed) return { ok: false, error: '这条提醒当前不在待确认队列里' }
      emit()
      return { ok: true, reminder: resolved.reminder }
    },

    /** Acknowledge every fired reminder. */
    ackAll() {
      const count = store.ackAll()
      if (count > 0) emit()
      return count
    },

    /** One scheduler step: handle everything due right now. Also safe to call manually in tests. */
    tick() {
      if (disposed) return { fired: 0, missed: 0 }
      const result = processDue(now())
      if (onTick !== null) {
        try { onTick() } catch (error) { logger?.warn?.(`[dsh-go-routine] onTick failed: ${error?.message ?? error}`) }
      }
      return result
    },

    /** Start the interval and process anything already due. */
    start() {
      if (timer !== null || disposed) return
      timer = setInterval(() => { runtime.tick() }, tickMs)
      timer.unref?.()
      runtime.tick()
    },

    /** Stop the interval and drop subscribers. */
    dispose() {
      if (disposed) return
      disposed = true
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
      listeners.clear()
    },

    get running() { return timer !== null && !disposed },
  }

  return runtime
}
