import test from 'node:test'
import assert from 'node:assert/strict'
import { clipChars, formatClock, formatDateTime, formatWhen, isRepeat, nextOccurrence, normalizeTime, parseTime } from '../lib/schedule.js'

test('parseTime and normalizeTime accept 24-hour HH:mm and reject garbage', () => {
  assert.deepEqual(parseTime('08:30'), { hour: 8, minute: 30 })
  assert.deepEqual(parseTime('8:05'), { hour: 8, minute: 5 })
  assert.deepEqual(parseTime(' 23:59 '), { hour: 23, minute: 59 })
  assert.equal(parseTime('24:00'), null)
  assert.equal(parseTime('12:60'), null)
  assert.equal(parseTime('8:5'), null)
  assert.equal(parseTime('0830'), null)
  assert.equal(parseTime(''), null)
  assert.equal(parseTime(null), null)
  assert.equal(normalizeTime('8:05'), '08:05')
  assert.equal(normalizeTime('08:30'), '08:30')
  assert.equal(normalizeTime('bad'), null)
})

test('isRepeat accepts only the three repeat modes', () => {
  for (const value of ['daily', 'weekday', 'once']) assert.equal(isRepeat(value), true)
  for (const value of ['weekly', 'monthly', 'DAILY', '', null, undefined, 1]) assert.equal(isRepeat(value), false)
})

test('nextOccurrence: daily rolls to tomorrow when the time already passed', () => {
  const base = new Date(2026, 11, 23, 10, 0, 0, 0).getTime()
  const next = nextOccurrence('08:30', 'daily', base)
  assert.equal(formatDateTime(next), '2026-12-24 08:30')
  const later = nextOccurrence('18:00', 'daily', base)
  assert.equal(formatDateTime(later), '2026-12-23 18:00')
  const exact = nextOccurrence('10:00', 'daily', base)
  assert.equal(formatDateTime(exact), '2026-12-24 10:00', 'a time equal to now is strictly in the future')
})

test('nextOccurrence: once fires at the next wall-clock time, weekday skips weekends', () => {
  const wednesday = new Date(2026, 11, 23, 10, 0, 0, 0).getTime()
  assert.equal(formatDateTime(nextOccurrence('11:00', 'once', wednesday)), '2026-12-23 11:00')
  assert.equal(formatDateTime(nextOccurrence('09:00', 'once', wednesday)), '2026-12-24 09:00')

  // 2026-12-25 is a Friday; a 09:00 weekday reminder after it lands on Monday 2026-12-28.
  const friday = new Date(2026, 11, 25, 10, 0, 0, 0).getTime()
  assert.equal(new Date(friday).getDay(), 5)
  assert.equal(formatDateTime(nextOccurrence('09:00', 'weekday', friday)), '2026-12-28 09:00')
  // 2026-12-26 is a Saturday; the same reminder lands on Monday too.
  const saturday = new Date(2026, 11, 26, 8, 0, 0, 0).getTime()
  assert.equal(new Date(saturday).getDay(), 6)
  assert.equal(formatDateTime(nextOccurrence('09:00', 'weekday', saturday)), '2026-12-28 09:00')
  // A weekday reminder later the same weekday stays today.
  assert.equal(formatDateTime(nextOccurrence('18:00', 'weekday', wednesday)), '2026-12-23 18:00')
})

test('nextOccurrence rejects invalid input', () => {
  assert.equal(nextOccurrence('25:00', 'daily', Date.now()), null)
  assert.equal(nextOccurrence('08:30', 'weekly', Date.now()), null)
  assert.equal(nextOccurrence('08:30', 'daily', Number.NaN), null)
})

test('formatClock / formatDateTime / formatWhen produce local labels', () => {
  const now = new Date(2026, 11, 23, 17, 0, 0).getTime()
  assert.equal(formatClock(new Date(2026, 11, 23, 8, 5).getTime()), '08:05')
  assert.equal(formatDateTime(new Date(2026, 11, 24, 8, 30).getTime()), '2026-12-24 08:30')
  assert.equal(formatWhen(new Date(2026, 11, 23, 22, 0).getTime(), now, 'zh-CN'), '今天 22:00')
  assert.equal(formatWhen(new Date(2026, 11, 24, 8, 30).getTime(), now, 'zh-CN'), '明天 08:30')
  assert.equal(formatWhen(new Date(2026, 11, 22, 8, 30).getTime(), now, 'zh-CN'), '昨天 08:30')
  assert.equal(formatWhen(new Date(2026, 11, 27, 8, 30).getTime(), now, 'zh-CN'), '12-27 08:30')
  assert.equal(formatWhen(new Date(2026, 11, 24, 8, 30).getTime(), now, 'en-US'), 'tomorrow 08:30')
  assert.equal(formatWhen(Number.NaN, now, 'zh-CN'), '')
})

test('clipChars counts code points and adds an ellipsis only when cut', () => {
  assert.equal(clipChars('喝水', 4), '喝水')
  assert.equal(clipChars('喝水提醒', 3), '喝水…')
  assert.equal(clipChars('😀😀😀', 2), '😀…')
  assert.equal(clipChars(undefined, 3), '')
})
