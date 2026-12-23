/**
 * Reminder persistence for dsh-go-routine.
 *
 * State lives in one JSON file (`<dataDir>/reminders.json`): the reminder
 * definitions, the pending (fired, not yet acknowledged) queue shown in the
 * status strip, and a small history ring. Every write goes through a temp file
 * plus rename so a killed engine cannot leave a half-written file behind.
 *
 * The store is synchronous and dependency-free so the scheduler, the command
 * handler and the native panel can share it without locks.
 * @module dsh-go-routine/store
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isRepeat, nextOccurrence, normalizeTime } from './schedule.js'

const STATE_VERSION = 1
export const TEXT_MAX = 60
const PENDING_MAX = 20
const HISTORY_MAX = 40

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function sanitizeReminder(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : null
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, TEXT_MAX) : ''
  const time = normalizeTime(raw.time)
  if (id === null || text === '' || time === null || !isRepeat(raw.repeat)) return null
  const done = raw.done === true
  const nextAt = Number.isFinite(raw.nextAt) ? raw.nextAt : null
  return {
    id,
    text,
    time,
    repeat: raw.repeat,
    done,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    nextAt: done ? null : nextAt,
    lastFiredAt: Number.isFinite(raw.lastFiredAt) ? raw.lastFiredAt : null,
  }
}

function sanitizePending(raw) {
  if (raw === null || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.text !== 'string') return null
  return { id: raw.id, text: raw.text.slice(0, TEXT_MAX), firedAt: Number.isFinite(raw.firedAt) ? raw.firedAt : 0 }
}

function sanitizeHistory(raw) {
  if (raw === null || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.text !== 'string') return null
  return {
    id: raw.id,
    text: raw.text.slice(0, TEXT_MAX),
    at: Number.isFinite(raw.at) ? raw.at : 0,
    kind: raw.kind === 'missed' ? 'missed' : 'fired',
    time: normalizeTime(raw.time) ?? '',
  }
}

/**
 * @param {{ file: string, now?: () => number, historyLimit?: number }} options
 */
export function createStore(options) {
  const file = options.file
  const now = options.now ?? (() => Date.now())
  const historyLimit = Number.isInteger(options.historyLimit) && options.historyLimit >= 1 ? options.historyLimit : HISTORY_MAX
  const state = { reminders: [], pending: [], history: [] }
  let saveError = ''

  function load() {
    let parsed = null
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') saveError = String(error?.message ?? error)
      return
    }
    if (parsed === null || typeof parsed !== 'object') return
    const reminders = Array.isArray(parsed.reminders) ? parsed.reminders.map(sanitizeReminder).filter(Boolean) : []
    const seen = new Set()
    for (const reminder of reminders) {
      if (seen.has(reminder.id)) reminder.id = crypto.randomUUID()
      seen.add(reminder.id)
      if (reminder.done) continue
      // A reminder loaded without a valid next time (hand-edited file) is re-armed from now.
      if (!Number.isFinite(reminder.nextAt)) reminder.nextAt = nextOccurrence(reminder.time, reminder.repeat, now())
    }
    state.reminders = reminders
    state.pending = Array.isArray(parsed.pending) ? parsed.pending.map(sanitizePending).filter(Boolean).slice(-PENDING_MAX) : []
    state.history = Array.isArray(parsed.history) ? parsed.history.map(sanitizeHistory).filter(Boolean).slice(0, historyLimit) : []
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ version: STATE_VERSION, reminders: state.reminders, pending: state.pending, history: state.history }, null, 2), 'utf8')
      fs.renameSync(tmp, file)
      saveError = ''
    } catch (error) {
      saveError = String(error?.message ?? error)
    }
  }

  load()

  return {
    file,
    get saveError() { return saveError },

    /** Active (not done) reminders ordered by next occurrence. */
    activeReminders() {
      return state.reminders
        .filter(reminder => !reminder.done && Number.isFinite(reminder.nextAt))
        .sort((left, right) => (left.nextAt - right.nextAt) || (left.createdAt - right.createdAt) || left.id.localeCompare(right.id))
        .map(clone)
    },

    allReminders() {
      return state.reminders.map(clone)
    },

    pending() {
      return state.pending.map(clone)
    },

    history() {
      return state.history.map(clone)
    },

    /**
     * Add one reminder and arm its next occurrence.
     * @param {{ text?: string, time?: string, repeat?: string }} input
     */
    add(input = {}) {
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      const time = normalizeTime(input.time)
      const repeat = isRepeat(input.repeat) ? input.repeat : null
      if (text === '') return { ok: false, code: 'EMPTY_TEXT', message: '提醒内容不能为空' }
      if ([...text].length > TEXT_MAX) return { ok: false, code: 'TEXT_TOO_LONG', message: `提醒内容最多 ${TEXT_MAX} 字` }
      if (time === null) return { ok: false, code: 'BAD_TIME', message: '时间格式应为 HH:mm（24 小时制，例如 08:30）' }
      if (repeat === null) return { ok: false, code: 'BAD_REPEAT', message: 'repeat 必须是 daily、weekday 或 once' }
      const at = now()
      const reminder = {
        id: crypto.randomUUID(),
        text,
        time,
        repeat,
        done: false,
        createdAt: at,
        nextAt: nextOccurrence(time, repeat, at),
        lastFiredAt: null,
      }
      state.reminders.push(reminder)
      save()
      return { ok: true, reminder: clone(reminder) }
    },

    /** Remove one reminder by exact id; returns the removed reminder or null. */
    remove(id) {
      const index = state.reminders.findIndex(reminder => reminder.id === id)
      if (index === -1) return null
      const [removed] = state.reminders.splice(index, 1)
      state.pending = state.pending.filter(item => item.id !== id)
      save()
      return clone(removed)
    },

    /** Acknowledge one fired reminder. */
    ack(id) {
      const before = state.pending.length
      state.pending = state.pending.filter(item => item.id !== id)
      if (state.pending.length === before) return false
      save()
      return true
    },

    /** Acknowledge every fired reminder; returns how many were cleared. */
    ackAll() {
      if (state.pending.length === 0) return 0
      const count = state.pending.length
      state.pending = []
      save()
      return count
    },

    /** Reminders whose next occurrence is at or before `now`. */
    due() {
      const at = now()
      return state.reminders
        .filter(reminder => !reminder.done && Number.isFinite(reminder.nextAt) && reminder.nextAt <= at)
        .sort((left, right) => left.nextAt - right.nextAt)
        .map(clone)
    },

    /**
     * Record a due reminder as fired: advance its next occurrence (or finish a
     * one-shot reminder), queue it as pending and append to history.
     */
    markFired(id) {
      const reminder = state.reminders.find(item => item.id === id)
      if (reminder === undefined) return null
      const at = now()
      reminder.lastFiredAt = at
      if (reminder.repeat === 'once') {
        reminder.done = true
        reminder.nextAt = null
      } else {
        reminder.nextAt = nextOccurrence(reminder.time, reminder.repeat, at)
      }
      state.pending = state.pending.filter(item => item.id !== reminder.id)
      state.pending.push({ id: reminder.id, text: reminder.text, firedAt: at })
      if (state.pending.length > PENDING_MAX) state.pending.splice(0, state.pending.length - PENDING_MAX)
      state.history.unshift({ id: reminder.id, text: reminder.text, at, kind: 'fired', time: reminder.time })
      if (state.history.length > historyLimit) state.history.length = historyLimit
      save()
      return clone(reminder)
    },

    /**
     * Record an overdue reminder that is beyond the catch-up window: skip the
     * missed occurrence without firing it, and keep the reminder armed.
     */
    markMissed(id) {
      const reminder = state.reminders.find(item => item.id === id)
      if (reminder === undefined) return null
      const at = now()
      if (reminder.repeat === 'once') {
        reminder.done = true
        reminder.nextAt = null
      } else {
        reminder.nextAt = nextOccurrence(reminder.time, reminder.repeat, at)
      }
      state.history.unshift({ id: reminder.id, text: reminder.text, at, kind: 'missed', time: reminder.time })
      if (state.history.length > historyLimit) state.history.length = historyLimit
      save()
      return clone(reminder)
    },
  }
}

/** Resolve the plugin data directory: explicit config, `$DSH_HOME`, or `~/.dsh`. */
export function resolveDataDir(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return path.resolve(configured.trim())
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME : path.join(os.homedir(), '.dsh')
  return path.join(home, 'dsh-go-routine')
}
