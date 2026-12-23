import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPusher } from '../lib/push.js'
import { createRuntime } from '../lib/runtime.js'
import { formatDateTime } from '../lib/schedule.js'
import { createStore } from '../lib/store.js'

function makeClock(start) {
  let current = start
  return { now: () => current, set: value => { current = value }, advance: ms => { current += ms } }
}

const START = new Date(2026, 11, 23, 10, 0, 0).getTime()

function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-go-routine-runtime-'))
  const clock = makeClock(options.start ?? START)
  const store = createStore({ file: path.join(dir, 'reminders.json'), now: clock.now })
  const calls = []
  const fetchImpl = options.fetchImpl ?? (async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 } })
  const pusher = createPusher({ provider: options.provider ?? 'off', url: options.url ?? 'https://ntfy.sh/demo', fetchImpl })
  const logger = { warnings: [], warn(message) { this.warnings.push(message) } }
  const runtime = createRuntime({ store, pusher, now: clock.now, logger, catchUpMs: options.catchUpMs })
  return {
    dir, clock, store, runtime, calls, logger, pusher,
    cleanup() {
      runtime.dispose()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('a due reminder fires once: pending entry, history, advanced next occurrence', () => {
  const fx = setup()
  try {
    const added = fx.runtime.add({ text: '喝水', time: '08:30', repeat: 'daily' }).reminder
    const changes = []
    const unsubscribe = fx.runtime.subscribe(() => changes.push(fx.runtime.snapshot()))
    assert.equal(fx.runtime.tick().fired, 0)

    fx.clock.set(new Date(2026, 11, 24, 8, 30, 1).getTime())
    assert.deepEqual(fx.runtime.tick(), { fired: 1, missed: 0 })
    const snapshot = fx.runtime.snapshot()
    assert.deepEqual(snapshot.pending.map(item => item.text), ['喝水'])
    assert.equal(snapshot.reminders[0].id, added.id)
    assert.equal(formatDateTime(snapshot.reminders[0].nextAt), '2026-12-25 08:30')
    assert.equal(snapshot.history[0].kind, 'fired')
    assert.equal(changes.length, 1)
    assert.equal(changes[0].pending.length, 1)

    // The same occurrence does not fire twice.
    assert.deepEqual(fx.runtime.tick(), { fired: 0, missed: 0 })
    assert.equal(fx.runtime.snapshot().pending.length, 1)
    assert.equal(fx.runtime.snapshot().history.length, 1)
    unsubscribe()
  } finally {
    fx.cleanup()
  }
})

test('catch-up window: a recently missed occurrence still fires, an old one is skipped', () => {
  const fx = setup({ catchUpMs: 5 * 60 * 1000 })
  try {
    fx.runtime.add({ text: '早就过了', time: '10:30', repeat: 'daily' })
    const recent = fx.runtime.add({ text: '刚刚到点', time: '12:58', repeat: 'daily' }).reminder

    // 13:00 — 10:30 is 2.5 hours late and skipped; 12:58 is 2 minutes late and fires.
    fx.clock.set(new Date(2026, 11, 23, 13, 0, 0).getTime())
    assert.deepEqual(fx.runtime.tick(), { fired: 1, missed: 1 })
    const snapshot = fx.runtime.snapshot()
    assert.deepEqual(snapshot.pending.map(item => item.id), [recent.id])
    assert.deepEqual(snapshot.history.map(item => item.kind), ['fired', 'missed'])
    assert.equal(snapshot.reminders.length, 2, 'both daily reminders stay armed')
  } finally {
    fx.cleanup()
  }
})

test('a once reminder finishes after firing; an old once reminder is recorded as missed', () => {
  const fx = setup()
  try {
    const once = fx.runtime.add({ text: '吃药', time: '22:00', repeat: 'once' }).reminder
    fx.clock.set(new Date(2026, 11, 23, 22, 0, 30).getTime())
    assert.equal(fx.runtime.tick().fired, 1)
    const snapshot = fx.runtime.snapshot()
    assert.equal(snapshot.reminders.length, 0)
    assert.equal(snapshot.pending[0].id, once.id)
    assert.equal(fx.store.allReminders()[0].done, true)

    const late = fx.runtime.add({ text: '拿快递', time: '23:00', repeat: 'once' }).reminder
    assert.equal(late.repeat, 'once')
    fx.clock.set(new Date(2026, 11, 25, 9, 0, 0).getTime())
    const result = fx.runtime.tick()
    assert.equal(result.missed >= 1, true)
    assert.equal(fx.runtime.snapshot().reminders.some(item => item.id === late.id), false)
  } finally {
    fx.cleanup()
  }
})

test('configured push channel sends exactly once when a reminder fires', async () => {
  const fx = setup({ provider: 'ntfy', url: 'https://ntfy.sh/demo' })
  try {
    fx.runtime.add({ text: '喝水', time: '08:30', repeat: 'daily' })
    fx.clock.set(new Date(2026, 11, 24, 8, 30, 1).getTime())
    fx.runtime.tick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fx.calls.length, 1)
    assert.equal(fx.calls[0].url, 'https://ntfy.sh/demo')
    assert.equal(fx.calls[0].init.method, 'POST')
    assert.match(fx.calls[0].init.body, /喝水/)
    assert.equal(fx.calls[0].init.headers.Title, 'DSH reminder')
    assert.equal(fx.runtime.snapshot().lastPush.ok, true)
    assert.equal(fx.runtime.snapshot().push.enabled, true)
    // Next day's occurrence sends again.
    fx.clock.set(new Date(2026, 11, 25, 8, 30, 1).getTime())
    fx.runtime.tick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fx.calls.length, 2)
  } finally {
    fx.cleanup()
  }
})

test('push failures are recorded without blocking the reminder', async () => {
  const fx = setup({ provider: 'webhook', url: 'https://hook.example.test/x', fetchImpl: async () => { throw new Error('ECONNREFUSED') } })
  try {
    fx.runtime.add({ text: '喝水', time: '08:30', repeat: 'daily' })
    fx.clock.set(new Date(2026, 11, 24, 8, 30, 1).getTime())
    assert.equal(fx.runtime.tick().fired, 1)
    await new Promise(resolve => setImmediate(resolve))
    const snapshot = fx.runtime.snapshot()
    assert.equal(snapshot.pending.length, 1)
    assert.equal(snapshot.lastPush.ok, false)
    assert.equal(snapshot.lastPush.reason, 'network')
    assert.match(fx.logger.warnings[0], /push failed: network/)
  } finally {
    fx.cleanup()
  }
})

test('no push channel: nothing is sent and the reminder waits as pending', () => {
  const fx = setup()
  try {
    fx.runtime.add({ text: '喝水', time: '08:30', repeat: 'daily' })
    fx.clock.set(new Date(2026, 11, 24, 8, 30, 1).getTime())
    fx.runtime.tick()
    assert.equal(fx.calls.length, 0)
    assert.equal(fx.runtime.snapshot().pending[0].text, '喝水')
    assert.equal(fx.runtime.snapshot().push.enabled, false)
  } finally {
    fx.cleanup()
  }
})

test('acknowledge, remove and id prefixes', () => {
  const fx = setup()
  try {
    const first = fx.runtime.add({ text: '喝水', time: '08:30', repeat: 'daily' }).reminder
    const second = fx.runtime.add({ text: '站会', time: '09:00', repeat: 'weekday' }).reminder
    fx.clock.set(new Date(2026, 11, 24, 8, 30, 1).getTime())
    fx.runtime.tick()
    assert.equal(fx.runtime.ackByKey(first.id.slice(0, 8)).ok, true)
    assert.equal(fx.runtime.snapshot().pending.length, 0)
    assert.equal(fx.runtime.ackByKey('nope').ok, false)

    fx.clock.set(new Date(2026, 11, 24, 9, 0, 1).getTime())
    fx.runtime.tick()
    assert.equal(fx.runtime.ackAll(), 1)
    assert.equal(fx.runtime.ackAll(), 0)

    assert.equal(fx.runtime.removeByKey(second.id.slice(0, 6)).ok, true)
    assert.equal(fx.runtime.removeByKey('missing').ok, false)
    assert.deepEqual(fx.runtime.snapshot().reminders.map(item => item.id), [first.id])
    assert.equal(fx.runtime.resolve(second.id.slice(0, 6)).reminder, null)
  } finally {
    fx.cleanup()
  }
})

test('add validation surfaces store messages and does not notify subscribers on failure', () => {
  const fx = setup()
  try {
    let changes = 0
    fx.runtime.subscribe(() => { changes += 1 })
    const bad = fx.runtime.add({ text: '', time: '08:30', repeat: 'daily' })
    assert.equal(bad.ok, false)
    assert.match(bad.message, /不能为空/)
    assert.equal(changes, 0)
    fx.runtime.add({ text: '喝水', time: '08:30', repeat: 'daily' })
    assert.equal(changes, 1)
  } finally {
    fx.cleanup()
  }
})

test('start runs one tick immediately, dispose stops the interval and drops subscribers', () => {
  const fx = setup()
  try {
    let changes = 0
    fx.runtime.subscribe(() => { changes += 1 })
    fx.runtime.start()
    assert.equal(fx.runtime.running, true)
    assert.equal(changes, 0, 'nothing due yet')
    fx.runtime.start()
    assert.equal(fx.runtime.running, true, 'start is idempotent')
    fx.runtime.dispose()
    assert.equal(fx.runtime.running, false)
    fx.runtime.add({ text: '喝水', time: '08:30', repeat: 'daily' })
    assert.equal(changes, 0, 'no subscriber is called after dispose')
    assert.deepEqual(fx.runtime.tick(), { fired: 0, missed: 0 })
  } finally {
    fx.cleanup()
  }
})
