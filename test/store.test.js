import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { formatDateTime } from '../lib/schedule.js'
import { createStore, resolveDataDir, TEXT_MAX } from '../lib/store.js'

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-go-routine-store-'))
  return { dir, file: path.join(dir, 'reminders.json') }
}

function makeClock(start) {
  let current = start
  return { now: () => current, set: value => { current = value }, advance: ms => { current += ms } }
}

const START = new Date(2026, 11, 23, 10, 0, 0).getTime()

test('add validates text, time and repeat and arms the next occurrence', () => {
  const { dir, file } = tempFile()
  const clock = makeClock(START)
  const store = createStore({ file, now: clock.now })
  try {
    assert.equal(store.add({ text: '   ', time: '08:30', repeat: 'daily' }).code, 'EMPTY_TEXT')
    assert.equal(store.add({ text: 'x'.repeat(TEXT_MAX + 1), time: '08:30', repeat: 'daily' }).code, 'TEXT_TOO_LONG')
    assert.equal(store.add({ text: '喝水', time: '25:00', repeat: 'daily' }).code, 'BAD_TIME')
    assert.equal(store.add({ text: '喝水', time: '08:30', repeat: 'weekly' }).code, 'BAD_REPEAT')

    const added = store.add({ text: '  喝水  ', time: '8:30', repeat: 'daily' })
    assert.equal(added.ok, true)
    assert.equal(added.reminder.text, '喝水')
    assert.equal(added.reminder.time, '08:30')
    assert.equal(added.reminder.done, false)
    assert.equal(formatDateTime(added.reminder.nextAt), '2026-12-24 08:30')
    assert.equal(store.activeReminders().length, 1)
    assert.equal(fs.existsSync(file), true)

    const once = store.add({ text: '吃药', time: '22:00', repeat: 'once' })
    assert.equal(formatDateTime(once.reminder.nextAt), '2026-12-23 22:00')
    // Active reminders sort by next occurrence.
    assert.deepEqual(store.activeReminders().map(item => item.text), ['吃药', '喝水'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('state survives a reload and a broken file starts empty with a reported error', () => {
  const { dir, file } = tempFile()
  const clock = makeClock(START)
  try {
    const first = createStore({ file, now: clock.now })
    const added = first.add({ text: '喝水', time: '08:30', repeat: 'daily' })
    const reloaded = createStore({ file, now: clock.now })
    assert.equal(reloaded.activeReminders().length, 1)
    assert.equal(reloaded.activeReminders()[0].id, added.reminder.id)
    assert.equal(reloaded.saveError, '')

    fs.writeFileSync(file, '{not json', 'utf8')
    const broken = createStore({ file, now: clock.now })
    assert.deepEqual(broken.activeReminders(), [])
    assert.notEqual(broken.saveError, '')
    broken.add({ text: '重新开始', time: '09:00', repeat: 'once' })
    assert.equal(createStore({ file, now: clock.now }).activeReminders()[0].text, '重新开始')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a loaded reminder without nextAt is re-armed from now; duplicates are re-keyed', () => {
  const { dir, file } = tempFile()
  const clock = makeClock(START)
  try {
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      reminders: [
        { id: 'same', text: '甲', time: '08:30', repeat: 'daily', done: false, createdAt: START },
        { id: 'same', text: '乙', time: '09:00', repeat: 'daily', done: false, createdAt: START, nextAt: START + 1000 },
        { id: 'bad', text: '', time: '08:30', repeat: 'daily' },
        { id: 'done', text: '已完成', time: '08:30', repeat: 'once', done: true, nextAt: null },
      ],
    }), 'utf8')
    const store = createStore({ file, now: clock.now })
    const all = store.allReminders()
    assert.equal(all.length, 3)
    assert.notEqual(all[0].id, all[1].id)
    assert.equal(formatDateTime(all[0].nextAt), '2026-12-24 08:30')
    assert.equal(store.activeReminders().length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('markFired advances recurring reminders, finishes one-shots and queues pending', () => {
  const { dir, file } = tempFile()
  const clock = makeClock(START)
  const store = createStore({ file, now: clock.now })
  try {
    const daily = store.add({ text: '喝水', time: '08:30', repeat: 'daily' }).reminder
    const once = store.add({ text: '吃药', time: '09:00', repeat: 'once' }).reminder

    clock.set(new Date(2026, 11, 24, 8, 30, 5).getTime())
    assert.deepEqual(store.due().map(item => item.id), [daily.id])
    const fired = store.markFired(daily.id)
    assert.equal(formatDateTime(fired.nextAt), '2026-12-25 08:30')
    assert.equal(formatDateTime(fired.lastFiredAt), '2026-12-24 08:30')
    assert.deepEqual(store.pending().map(item => item.text), ['喝水'])
    assert.equal(store.history()[0].kind, 'fired')

    clock.set(new Date(2026, 11, 24, 9, 0, 5).getTime())
    assert.deepEqual(store.due().map(item => item.id), [once.id])
    store.markFired(once.id)
    assert.equal(store.activeReminders().map(item => item.id).includes(once.id), false)
    assert.equal(store.allReminders().find(item => item.id === once.id).done, true)
    assert.equal(store.pending().length, 2)

    assert.equal(store.ack(daily.id), true)
    assert.equal(store.ack(daily.id), false)
    assert.equal(store.pending().map(item => item.text).join(','), '吃药')
    assert.equal(store.ackAll(), 1)
    assert.equal(store.pending().length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('markMissed skips the occurrence, keeps recurring reminders armed and finishes one-shots', () => {
  const { dir, file } = tempFile()
  const clock = makeClock(START)
  const store = createStore({ file, now: clock.now })
  try {
    const daily = store.add({ text: '喝水', time: '08:30', repeat: 'daily' }).reminder
    const once = store.add({ text: '吃药', time: '09:00', repeat: 'once' }).reminder
    clock.set(new Date(2026, 11, 26, 12, 0, 0).getTime())
    assert.deepEqual(store.due().map(item => item.id).sort(), [daily.id, once.id].sort())
    store.markMissed(daily.id)
    store.markMissed(once.id)
    assert.equal(formatDateTime(store.allReminders().find(item => item.id === daily.id).nextAt), '2026-12-27 08:30')
    assert.equal(store.allReminders().find(item => item.id === once.id).done, true)
    assert.equal(store.pending().length, 0, 'a missed reminder does not join the pending queue')
    assert.deepEqual(store.history().map(item => item.kind), ['missed', 'missed'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('remove drops the reminder and its pending entry', () => {
  const { dir, file } = tempFile()
  const clock = makeClock(START)
  const store = createStore({ file, now: clock.now })
  try {
    const added = store.add({ text: '喝水', time: '08:30', repeat: 'daily' }).reminder
    clock.set(new Date(2026, 11, 24, 8, 30, 5).getTime())
    store.markFired(added.id)
    assert.equal(store.remove(added.id).id, added.id)
    assert.equal(store.remove(added.id), null)
    assert.equal(store.pending().length, 0)
    assert.equal(store.activeReminders().length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveDataDir prefers DSH_HOME and falls back to ~/.dsh', () => {
  const saved = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = path.join(os.tmpdir(), 'dsh-home-test')
    assert.equal(resolveDataDir(''), path.join(os.tmpdir(), 'dsh-home-test', 'dsh-go-routine'))
    assert.equal(resolveDataDir(' /tmp/custom '), path.resolve('/tmp/custom'))
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})
