/**
 * dsh-go-routine — 定时提醒（轻提醒 + 内置自动化任务看板）for DeepSeek Harness
 * and the DSH Go app.
 *
 * What it adds on top of the app's built-in 自动化任务 (schedule):
 * - Light reminders that fire **without a model call**: stored locally, shown
 *   in the native status strip and panel, acknowledged there, optional push to
 *   ntfy / Bark / webhook so the phone notification bar can wake you.
 * - A read-only native panel listing built-in scheduled tasks (when the host
 *   exposes `ctx.schedule`) with "run now", plus one-tap templates that insert
 *   a `schedule_create` request into the composer (the app then shows its own
 *   authorization card).
 * - A `/remind` slash command and a `routine_reminder` tool so both the human
 *   and the agent can manage reminders; the tool carries a native card.
 *
 * Honest platform bounds (see README): plugins cannot post system
 * notifications and get no background service or wake-up API; reminders fire
 * only while the engine process is running and reach the notification bar
 * only through a configured push channel or the app's own chat notifications.
 * @module dsh-go-routine
 */
import path from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import { createRemindCommand } from './command.js'
import { createPusher, PUSH_PROVIDERS } from './push.js'
import { createRuntime } from './runtime.js'
import { createStore, resolveDataDir } from './store.js'
import { createReminderTool } from './tool.js'
import { agendaView, defaultForm, stripData, templatePrompt, words } from './view.js'

export const name = 'dsh-go-routine'
export const inject = ['tools']
export const VERSION = '0.1.0'

/** Defaults mirror the Schemastery schema below. */
export const DEFAULT_CONFIG = Object.freeze({
  pushProvider: 'off',
  pushUrl: '',
})

/** Plugin configuration; both fields have working defaults and render as the app's native settings form. */
export const Config = Schema.object({
  pushProvider: Schema.union([...PUSH_PROVIDERS]).default('off')
    .description({
      zh: '提醒到点时额外发送到手机通知栏的通道（可选）。DSH Go 插件自身不能发系统通知：不设置时提醒只在 App 内状态条/面板显示。',
      en: 'Optional channel used to deliver reminders to the phone notification bar. Plugins cannot post system notifications: without a channel, reminders stay inside DSH Go (strip / panel).',
    }),
  pushUrl: Schema.string().default('')
    .description({
      zh: '推送地址：ntfy 填主题 URL（如 https://ntfy.sh/你的私有主题），Bark 填 https://api.day.app/<key>，webhook 填完整回调 URL。',
      en: 'Delivery URL: an ntfy topic URL, a Bark URL (https://api.day.app/<key>), or a full webhook URL.',
    }),
})

/** Normalize a raw config object into complete, validated values. */
export function resolveConfig(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  return {
    pushProvider: PUSH_PROVIDERS.includes(source.pushProvider) ? source.pushProvider : DEFAULT_CONFIG.pushProvider,
    pushUrl: typeof source.pushUrl === 'string' ? source.pushUrl.trim() : '',
  }
}

function emptyTasks() {
  return { available: false, items: [], loading: false, fetchedAt: 0 }
}

/**
 * Register the plugin on the host context.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config raw config (already validated by the host in production)
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  const now = () => Date.now()
  const dataDir = resolveDataDir('')
  const store = createStore({ file: path.join(dataDir, 'reminders.json'), now })
  const pusher = createPusher({ provider: cfg.pushProvider, url: cfg.pushUrl, logger: ctx.logger })

  let bridge = null
  const stripEmitters = new Set()
  let tasksCache = emptyTasks()
  let ticksUntilTaskRefresh = 0

  function tasksSnapshot() {
    return { available: tasksCache.available, items: tasksCache.items }
  }

  function pushStrips() {
    for (const send of [...stripEmitters]) {
      try { send() } catch (error) { ctx.logger?.warn?.(`[dsh-go-routine] strip emit failed: ${error?.message ?? error}`) }
    }
  }

  function refreshPanel() {
    try { bridge?.refresh?.('agenda') } catch { /* bridge gone or panel closed */ }
  }

  function notifyNative() {
    pushStrips()
    refreshPanel()
  }

  function scheduleService() {
    try {
      return typeof ctx.get === 'function' ? ctx.get('schedule') : undefined
    } catch {
      return undefined
    }
  }

  /** Read active built-in scheduled tasks (read-only) and refresh native surfaces when they changed. */
  async function refreshTasks() {
    const service = scheduleService()
    if (service === undefined || service === null || typeof service.list !== 'function') {
      if (tasksCache.available) {
        tasksCache = { ...emptyTasks(), fetchedAt: now() }
        notifyNative()
      }
      return
    }
    if (tasksCache.loading) return
    tasksCache.loading = true
    try {
      const page = await service.list({ active: true, limit: 8 })
      const items = (Array.isArray(page?.items) ? page.items : [])
        .filter(item => item !== null && typeof item === 'object' && typeof item.id === 'string')
        .slice(0, 8)
        .map(item => ({
          id: item.id,
          title: typeof item.title === 'string' && item.title.trim() !== '' ? item.title.trim().slice(0, 60) : '定时任务',
          status: item.status === 'paused' || item.status === 'ended' ? item.status : 'active',
          scheduledAt: typeof item.scheduledAt === 'string' ? item.scheduledAt : '',
        }))
      const next = { available: true, items, loading: false, fetchedAt: now() }
      const changed = JSON.stringify({ a: tasksCache.available, i: tasksCache.items }) !== JSON.stringify({ a: true, i: items })
      tasksCache = next
      if (changed) notifyNative()
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-go-routine] schedule list failed: ${error?.message ?? error}`)
      const wasAvailable = tasksCache.available
      tasksCache = { ...emptyTasks(), fetchedAt: now() }
      if (wasAvailable) notifyNative()
    }
  }

  const runtime = createRuntime({
    store,
    pusher,
    now,
    logger: ctx.logger,
    onTick: () => {
      ticksUntilTaskRefresh += 1
      if (ticksUntilTaskRefresh >= 3) {
        ticksUntilTaskRefresh = 0
        void refreshTasks()
      }
    },
  })

  // Any reminder state change (fired, missed, added, removed, acknowledged, push result) refreshes the app surfaces.
  runtime.subscribe(() => { notifyNative() })

  // 1. Model-facing tool with a native card.
  ctx.tools.register(createReminderTool({ runtime }))

  // 2. Slash command (native on every host, including relay and older apps).
  ctx.inject(['commands'], (commandCtx) => {
    const commands = commandCtx.commands
    if (!commands || typeof commands.register !== 'function') return
    commands.register(createRemindCommand({ runtime }))
  })

  // 3. Scheduler lifecycle: starts with the plugin, stops on unload.
  ctx.effect(() => {
    runtime.start()
    void refreshTasks()
    return () => { runtime.dispose() }
  }, 'dsh-go-routine: reminder scheduler')

  // 4. Built-in schedule service notifications (best effort; polling covers missed events).
  if (typeof ctx.on === 'function') {
    try {
      ctx.on('schedule/changed', () => { void refreshTasks() })
    } catch { /* very old host without events */ }
  }

  // 5. Native surfaces of the DSH Go app (only present when the bridge is connected).
  ctx.inject(['dshGo'], (bridgeCtx) => {
    bridge = bridgeCtx.dshGo

    bridge.strip('next', (scope, emit, caps) => {
      const send = () => emit(stripData(runtime.snapshot(), tasksSnapshot(), caps?.locale))
      send()
      stripEmitters.add(send)
      void refreshTasks()
      return () => { stripEmitters.delete(send) }
    })

    bridge.panel('agenda', {
      view: (_scope, caps) => agendaView({ snapshot: runtime.snapshot(), tasks: tasksSnapshot(), caps }),
      data: (_scope, emit) => {
        emit({ form: defaultForm() })
        return () => {}
      },
      actions: {
        add: (_scope, event) => {
          const values = event?.value?.values ?? {}
          const localize = words(event?.locale)
          const added = runtime.add({
            text: values['data.form.text'],
            time: values['data.form.time'],
            repeat: values['data.form.repeat'],
          })
          if (!added.ok) throw new Error(added.message)
          return [
            { type: 'patch', data: { form: defaultForm() } },
            { type: 'refresh', id: 'agenda' },
            { type: 'toast', text: localize.added },
          ]
        },
        ackAll: (_scope, event) => {
          runtime.ackAll()
          return { toast: words(event?.locale).acked }
        },
        remove: (_scope, event) => {
          const removed = runtime.removeByKey(typeof event?.value?.value === 'string' ? event.value.value : '')
          if (!removed.ok) throw new Error(removed.error)
          return { toast: words(event?.locale).removed }
        },
        runTask: (_scope, event) => {
          const localize = words(event?.locale)
          const service = scheduleService()
          const id = typeof event?.value?.id === 'string' ? event.value.id : ''
          if (id === '' || service === undefined || service === null || typeof service.run !== 'function') {
            throw new Error(localize.runFailed)
          }
          try {
            const pending = service.run({ id })
            if (pending !== null && typeof pending === 'object' && typeof pending.then === 'function') {
              pending.then(() => { void refreshTasks() }, () => {})
            }
          } catch (error) {
            ctx.logger?.warn?.(`[dsh-go-routine] run failed: ${error?.message ?? error}`)
            throw new Error(localize.runFailed)
          }
          return { toast: localize.runNow }
        },
        template: (_scope, event) => {
          const key = typeof event?.value?.key === 'string' ? event.value.key : ''
          const prompt = templatePrompt(key, event?.locale)
          if (prompt === undefined) return undefined
          return { insert: prompt }
        },
      },
    })

    void refreshTasks()
  })

  const pushState = cfg.pushProvider === 'off' ? 'off' : pusher.enabled ? cfg.pushProvider : `off (${pusher.disabledReason})`
  ctx.logger?.info?.(`[dsh-go-routine] loaded: reminders at ${dataDir} · push=${pushState} · native strip+panel via dshGo bridge`)
}
